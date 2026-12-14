/**
 * Penalty Management service — all DB access for drm.penalties.
 *
 * Honest data only. Reuses the increment service's user helpers
 * (fetchUsers / groupUsersByRole / fetchUserById) so the employee dropdown and
 * naming are consistent across HR features. Soft-delete via deleted_at; deleted
 * rows never appear in listings/details.
 */
import { legacyNotHiddenSql } from "../utils/attribute-legacy";
import { pool } from "../db";
import { NotificationService } from "./notification-service";

export const PENALTY_STATUSES = ["PENDING", "APPROVED", "REJECTED", "CANCELLED"] as const;
export type PenaltyStatus = (typeof PENALTY_STATUSES)[number];

export const PENALTY_HEADS = [
  "Missed Deadline",
  "Quality Issue",
  "Policy Violation",
  "Late Arrival",
  "Late Arrival After Lunch",
  "Mobile",
  "GM Pending AC",
  "Rework / Revision",
  "Complaint",
  "Other",
];

/**
 * Penalty Head names + default amounts — the same list DRM Setting -> Attributes ->
 * Penalty Head shows: the old-DRM heads (legacy_archive.webxl_penalty_head) followed by
 * heads added in the new app (drm.attributes, category "Penalty Head"). A new-app head
 * with the same name overrides the old amount. The hard-coded list is only a fallback
 * when both sources are empty.
 */
export async function getPenaltyHeadCatalog(): Promise<{ name: string; amount: number | null }[]> {
  const toAmount = (v: string | null) => (v != null && String(v).trim() !== "" && !Number.isNaN(Number(v)) ? Number(v) : null);
  const merged = new Map<string, { name: string; amount: number | null }>();
  try {
    const legacy = await pool.query(
      `select trim(head) as name, nullif(trim(amount), '') as amount
         from legacy_archive.webxl_penalty_head ph
        where nullif(trim(head), '') is not null
          and ${legacyNotHiddenSql("webxl_penalty_head", "ph")}
        order by _legacy_pk::int asc`,
    );
    for (const r of legacy.rows) {
      const key = String(r.name).toLowerCase();
      if (!merged.has(key)) merged.set(key, { name: r.name, amount: toAmount(r.amount) });
    }
  } catch {
    /* archive not present in this database */
  }
  try {
    const modern = await pool.query(
      `select trim(name) as name, amount from drm.attributes
        where category = 'Penalty Head' and parent_id is null and deleted_at is null and nullif(trim(name), '') is not null
        order by created_at asc`,
    );
    for (const r of modern.rows) {
      const key = String(r.name).toLowerCase();
      const prev = merged.get(key);
      merged.set(key, { name: prev?.name ?? r.name, amount: toAmount(r.amount) ?? prev?.amount ?? null });
    }
  } catch {
    /* ignore */
  }
  if (merged.size === 0) return PENALTY_HEADS.map((name) => ({ name, amount: null }));
  return Array.from(merged.values());
}

// Columns selected for a penalty row, joined with employee/creator/approver names.
const ROW_SELECT = `
  p.id,
  p.employee_id            as "employeeId",
  coalesce(e.full_name, e.name, e.email) as "employeeName",
  e.email                  as "employeeEmail",
  p.department,
  p.penalty_head           as "penaltyHead",
  p.reason,
  p.amount,
  p.penalty_date           as "penaltyDate",
  p.approval_status        as "approvalStatus",
  p.attachment_url         as "attachmentUrl",
  p.attachment_name        as "attachmentName",
  p.manager_remarks        as "managerRemarks",
  p.hod_remarks            as "hodRemarks",
  p.created_by             as "addedById",
  coalesce(c.full_name, c.name, c.email) as "addedByName",
  coalesce(a.full_name, a.name, a.email) as "approvedByName",
  p.approved_at            as "approvedAt",
  coalesce(r.full_name, r.name, r.email) as "rejectedByName",
  p.rejected_at            as "rejectedAt",
  p.employee_acknowledged_at as "employeeAcknowledgedAt",
  coalesce(p.status, 'ACTIVE') as "status",
  p.void_reason            as "voidReason",
  p.voided_by              as "voidedById",
  coalesce(v.full_name, v.name, v.email) as "voidedByName",
  p.voided_at              as "voidedAt",
  p.employee_disputed_at   as "employeeDisputedAt",
  p.dispute_reason         as "disputeReason",
  p.dispute_status         as "disputeStatus",
  p.dispute_resolved_by    as "disputeResolvedById",
  coalesce(d.full_name, d.name, d.email) as "disputeResolvedByName",
  p.dispute_resolved_at    as "disputeResolvedAt",
  p.dispute_resolution_note as "disputeResolutionNote",
  p.created_at             as "createdAt",
  p.updated_at             as "updatedAt"
`;

const ROW_JOINS = `
  from drm.penalties p
  left join drm.users e on e.id = p.employee_id
  left join drm.users c on c.id = p.created_by
  left join drm.users a on a.id = p.approved_by
  left join drm.users r on r.id = p.rejected_by
  left join drm.users v on v.id = p.voided_by
  left join drm.users d on d.id = p.dispute_resolved_by
`;

export interface ListFilters {
  page?: number;
  limit?: number;
  search?: string;
  employeeId?: string;
  department?: string;
  // Exact penalty-head filter (one of PENALTY_HEADS).
  penaltyHead?: string;
  // Branch filter — resolved against the employee's users.branch.
  branch?: string;
  // Approval-status filter (PENDING/APPROVED/REJECTED/CANCELLED).
  approvalStatus?: string;
  // Lifecycle-status filter (ACTIVE/VOIDED), distinct from approvalStatus.
  status?: string;
  startDate?: string;
  endDate?: string;
  // When set, restrict to penalties whose employee_id is in this list (access scope).
  allowedEmployeeIds?: string[] | null;
  // When set, restrict to penalties created by this user (employee self / mine flag).
  createdBy?: string;
}

export async function listPenalties(filters: ListFilters) {
  const where: string[] = ["p.deleted_at is null"];
  const params: any[] = [];
  let i = 1;

  if (filters.employeeId) {
    where.push(`p.employee_id::text = $${i++}::text`);
    params.push(filters.employeeId);
  }
  if (filters.department) {
    where.push(`p.department = $${i++}`);
    params.push(filters.department);
  }
  if (filters.penaltyHead) {
    where.push(`p.penalty_head = $${i++}`);
    params.push(filters.penaltyHead);
  }
  if (filters.branch) {
    where.push(`e.branch = $${i++}`);
    params.push(filters.branch);
  }
  if (filters.approvalStatus) {
    where.push(`p.approval_status = $${i++}`);
    params.push(filters.approvalStatus.toUpperCase());
  }
  if (filters.status) {
    where.push(`coalesce(p.status, 'ACTIVE') = $${i++}`);
    params.push(filters.status.toUpperCase());
  }
  if (filters.startDate) {
    where.push(`p.penalty_date >= $${i++}`);
    params.push(filters.startDate);
  }
  if (filters.endDate) {
    where.push(`p.penalty_date <= $${i++}`);
    params.push(filters.endDate);
  }
  if (filters.createdBy) {
    where.push(`p.created_by::text = $${i++}::text`);
    params.push(filters.createdBy);
  }
  if (Array.isArray(filters.allowedEmployeeIds)) {
    if (filters.allowedEmployeeIds.length === 0) {
      where.push("false");
    } else {
      where.push(`p.employee_id::text = ANY($${i++}::text[])`);
      params.push(filters.allowedEmployeeIds.map(String));
    }
  }
  if (filters.search) {
    where.push(
      `(coalesce(e.full_name, e.name, e.email) ilike $${i} or p.penalty_head ilike $${i} or p.reason ilike $${i} or p.department ilike $${i})`,
    );
    params.push(`%${filters.search}%`);
    i++;
  }

  const whereSql = `where ${where.join(" and ")}`;
  const page = Math.max(1, filters.page || 1);
  const limit = Math.min(200, Math.max(1, filters.limit || 10));
  const offset = (page - 1) * limit;

  // Summary across the whole filtered set (not just the page).
  // VOIDED penalties are excluded from the approval-state counts and the money
  // total (a void cancels the financial liability); they get their own bucket.
  const summaryQ = await pool.query(
    `select
       count(*)::int as "totalPenalties",
       count(*) filter (where coalesce(p.status,'ACTIVE') <> 'VOIDED' and p.approval_status = 'PENDING')::int as "pendingCount",
       count(*) filter (where coalesce(p.status,'ACTIVE') <> 'VOIDED' and p.approval_status = 'APPROVED')::int as "approvedCount",
       count(*) filter (where coalesce(p.status,'ACTIVE') <> 'VOIDED' and p.approval_status = 'REJECTED')::int as "rejectedCount",
       count(*) filter (where coalesce(p.status,'ACTIVE') = 'VOIDED')::int as "voidedCount",
       coalesce(sum(p.amount) filter (where coalesce(p.status,'ACTIVE') <> 'VOIDED'), 0) as "totalAmount"
     ${ROW_JOINS} ${whereSql}`,
    params,
  );
  const summary = summaryQ.rows[0] || {
    totalPenalties: 0, pendingCount: 0, approvedCount: 0, rejectedCount: 0, voidedCount: 0, totalAmount: 0,
  };

  const dataQ = await pool.query(
    `select ${ROW_SELECT} ${ROW_JOINS} ${whereSql}
     order by p.penalty_date desc, p.created_at desc
     limit $${i++} offset $${i++}`,
    [...params, limit, offset],
  );

  const total = Number(summary.totalPenalties) || 0;
  return {
    data: dataQ.rows,
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    summary: {
      totalPenalties: Number(summary.totalPenalties) || 0,
      pendingCount: Number(summary.pendingCount) || 0,
      approvedCount: Number(summary.approvedCount) || 0,
      rejectedCount: Number(summary.rejectedCount) || 0,
      voidedCount: Number(summary.voidedCount) || 0,
      totalAmount: Number(summary.totalAmount) || 0,
    },
  };
}

export async function getPenaltyById(id: string) {
  const { rows } = await pool.query(
    `select ${ROW_SELECT} ${ROW_JOINS} where p.id::text = $1::text and p.deleted_at is null limit 1`,
    [id],
  );
  return rows[0] || null;
}

// Employee-first workflow: new penalties go straight to the assignee (notification
// + login popup) for Confirm / Reject — no HOD pre-approval required.
export async function getPendingAcknowledgementForEmployee(employeeId: string) {
  const { rows } = await pool.query(
    `select ${ROW_SELECT} ${ROW_JOINS}
      where p.employee_id::text = $1::text
        and p.deleted_at is null
        and coalesce(p.status, 'ACTIVE') <> 'VOIDED'
        and p.employee_acknowledged_at is null
        and coalesce(p.dispute_status, '') <> 'PENDING'
        and p.approval_status in ('PENDING', 'APPROVED')
      order by p.created_at desc`,
    [employeeId],
  );
  return rows;
}

/** Old DRM: the penalized employee never sees who recorded the penalty. */
export function redactPenaltyIssuerForEmployeeView<T extends { employeeId?: string; addedByName?: unknown; addedById?: unknown }>(
  row: T,
  viewerUserId: string,
): T {
  if (!row?.employeeId || String(row.employeeId) !== String(viewerUserId)) return row;
  return { ...row, addedByName: null, addedById: null };
}

/** Raw row (incl. created_by/employee_id/status/deleted_at) for permission checks. */
export async function getPenaltyRaw(id: string) {
  const { rows } = await pool.query(
    `select id, employee_id as "employeeId", created_by as "createdBy", department,
            approval_status as "approvalStatus", coalesce(status, 'ACTIVE') as "status",
            deleted_at as "deletedAt", employee_acknowledged_at as "employeeAcknowledgedAt",
            dispute_status as "disputeStatus"
       from drm.penalties where id::text = $1::text limit 1`,
    [id],
  );
  return rows[0] || null;
}

export interface CreatePenaltyInput {
  employeeId: string;
  department?: string | null;
  penaltyHead: string;
  reason: string;
  amount: number;
  penaltyDate: string;
  createdBy: string;
  approvalStatus?: string;
  attachmentUrl?: string | null;
  attachmentName?: string | null;
  managerRemarks?: string | null;
}

export async function createPenalty(input: CreatePenaltyInput) {
  const status = (input.approvalStatus || "PENDING").toUpperCase();
  const isApproved = status === "APPROVED";
  const { rows } = await pool.query(
    `insert into drm.penalties
       (employee_id, department, penalty_head, reason, amount, penalty_date,
        created_by, approval_status, attachment_url, attachment_name, manager_remarks,
        approved_by, approved_at)
     values ($1::uuid,$2,$3,$4,$5,$6,$7::uuid,$8,$9,$10,$11,
        $12::uuid, case when $12::uuid is not null then now() else null end)
     returning id`,
    [
      input.employeeId,
      input.department ?? null,
      input.penaltyHead,
      input.reason,
      input.amount,
      input.penaltyDate,
      input.createdBy,
      status,
      input.attachmentUrl ?? null,
      input.attachmentName ?? null,
      input.managerRemarks ?? null,
      isApproved ? input.createdBy : null,
    ],
  );
  const id = rows[0].id;

  // Lightweight notification: employee notified of new penalty.
  try {
    await NotificationService.notify({
      userId: input.employeeId,
      message: `A penalty (${input.penaltyHead}) of ${input.amount} was assigned to you — please confirm or reject.`,
      type: "WARNING",
      targetUrl: "/drm/add-penalty",
      module: "penalty",
      entityType: "Penalty",
      entityId: String(id),
    });
  } catch { /* non-fatal */ }

  return getPenaltyById(id);
}

export interface UpdatePenaltyInput {
  employeeId?: string;
  department?: string | null;
  penaltyHead?: string;
  reason?: string;
  amount?: number;
  penaltyDate?: string;
  attachmentUrl?: string | null;
  attachmentName?: string | null;
  managerRemarks?: string | null;
}

export async function updatePenalty(id: string, input: UpdatePenaltyInput) {
  const sets: string[] = [];
  const params: any[] = [];
  let i = 1;
  const map: Record<string, any> = {
    employee_id: input.employeeId,
    department: input.department,
    penalty_head: input.penaltyHead,
    reason: input.reason,
    amount: input.amount,
    penalty_date: input.penaltyDate,
    attachment_url: input.attachmentUrl,
    attachment_name: input.attachmentName,
    manager_remarks: input.managerRemarks,
  };
  for (const [col, val] of Object.entries(map)) {
    if (val !== undefined) {
      sets.push(`${col} = $${i++}`);
      params.push(val);
    }
  }
  if (sets.length === 0) return getPenaltyById(id);
  sets.push(`updated_at = now()`);
  params.push(id);
  await pool.query(
    `update drm.penalties set ${sets.join(", ")} where id::text = $${i}::text and deleted_at is null`,
    params,
  );
  return getPenaltyById(id);
}

export async function decidePenalty(
  id: string,
  decider: string,
  status: "APPROVED" | "REJECTED",
  hodRemarks?: string | null,
) {
  if (status === "APPROVED") {
    await pool.query(
      `update drm.penalties
         set approval_status = 'APPROVED', approved_by = $2, approved_at = now(),
             rejected_by = null, rejected_at = null, hod_remarks = coalesce($3, hod_remarks),
             updated_at = now()
       where id::text = $1::text and deleted_at is null`,
      [id, decider, hodRemarks ?? null],
    );
  } else {
    await pool.query(
      `update drm.penalties
         set approval_status = 'REJECTED', rejected_by = $2, rejected_at = now(),
             hod_remarks = coalesce($3, hod_remarks), updated_at = now()
       where id::text = $1::text and deleted_at is null`,
      [id, decider, hodRemarks ?? null],
    );
  }
  const updated = await getPenaltyById(id);
  // Notify the creator of the decision.
  try {
    if (updated?.addedById) {
      await NotificationService.notify({
        userId: updated.addedById,
        message: `Penalty for ${updated.employeeName ?? "employee"} was ${status.toLowerCase()}.`,
        type: status === "APPROVED" ? "SUCCESS" : "ERROR",
        targetUrl: "/drm/add-penalty",
      });
    }
  } catch { /* non-fatal */ }
  return updated;
}

export async function acknowledgePenalty(id: string) {
  await pool.query(
    `update drm.penalties
       set employee_acknowledged_at = now(),
           approval_status = 'APPROVED',
           updated_at = now()
     where id::text = $1::text and deleted_at is null`,
    [id],
  );
  return getPenaltyById(id);
}

/** After employee rejection — assign to another person and reset their response. */
export async function reassignPenaltyAfterRejection(
  id: string,
  input: { employeeId: string; penaltyHead?: string; amount?: number; reason?: string },
) {
  const { rows } = await pool.query(
    `update drm.penalties
       set employee_id = $2::uuid,
           penalty_head = coalesce($3, penalty_head),
           amount = coalesce($4, amount),
           reason = coalesce($5, reason, penalty_head),
           employee_acknowledged_at = null,
           employee_disputed_at = null,
           dispute_reason = null,
           dispute_status = null,
           dispute_resolved_by = null,
           dispute_resolved_at = null,
           dispute_resolution_note = null,
           approval_status = 'PENDING',
           updated_at = now()
     where id::text = $1::text and deleted_at is null and dispute_status = 'PENDING'
     returning id`,
    [
      id,
      input.employeeId,
      input.penaltyHead ?? null,
      input.amount ?? null,
      input.reason ?? null,
    ],
  );
  if (!rows[0]?.id) return null;
  const updated = await getPenaltyById(id);
  try {
    if (updated?.employeeId) {
      await NotificationService.notify({
        userId: updated.employeeId,
        message: `A penalty (${updated.penaltyHead}) of ${updated.amount} was assigned to you — please confirm or reject.`,
        type: "WARNING",
        targetUrl: "/drm/add-penalty",
      });
    }
  } catch { /* non-fatal */ }
  return updated;
}

// The penalized employee pushes back with a reason instead of accepting.
// Mutually exclusive with acknowledge — the route blocks disputing an
// already-acknowledged penalty and vice versa.
export async function disputePenalty(id: string, reason: string) {
  await pool.query(
    `update drm.penalties
       set employee_disputed_at = now(), dispute_reason = $2, dispute_status = 'PENDING',
           updated_at = now()
     where id::text = $1::text and deleted_at is null`,
    [id, reason],
  );
  const updated = await getPenaltyById(id);
  // Notify creator; account/HOD/admin review the rejection reason on Add Penalty.
  try {
    if (updated?.addedById) {
      await NotificationService.notify({
        userId: updated.addedById,
        message: `${updated.employeeName ?? "An employee"} rejected a penalty (${updated.penaltyHead}). Reason: ${reason}`,
        type: "WARNING",
        targetUrl: "/drm/add-penalty",
      });
    }
  } catch { /* non-fatal */ }
  return updated;
}

// A decide-scoped manager/HOD resolves a pending dispute: "uphold" leaves the
// penalty exactly as it was (still APPROVED, still counts for salary);
// "withdraw" voids it via the same voidPenalty() path the HOD already uses
// elsewhere, so there's only one place that actually cancels a penalty.
export async function resolveDispute(
  id: string,
  resolvedBy: string,
  action: "uphold" | "withdraw",
  note?: string | null,
) {
  if (action === "withdraw") {
    const voided = await voidPenalty(id, resolvedBy, note || "Dispute upheld — penalty withdrawn.");
    if (!voided) return null;
  }
  const { rowCount } = await pool.query(
    `update drm.penalties
       set dispute_status = 'RESOLVED', dispute_resolved_by = $2::uuid, dispute_resolved_at = now(),
           dispute_resolution_note = $3, updated_at = now()
     where id::text = $1::text and deleted_at is null and dispute_status = 'PENDING'`,
    [id, resolvedBy, note ?? null],
  );
  if (!rowCount && action === "uphold") return null;
  const updated = await getPenaltyById(id);
  try {
    if (updated?.employeeId) {
      await NotificationService.notify({
        userId: updated.employeeId,
        message: action === "withdraw"
          ? `Your dispute of a penalty (${updated.penaltyHead}) was upheld — it has been withdrawn.`
          : `Your dispute of a penalty (${updated.penaltyHead}) was reviewed and the penalty stands.`,
        type: action === "withdraw" ? "SUCCESS" : "INFO",
        targetUrl: "/drm/add-penalty",
      });
    }
  } catch { /* non-fatal */ }
  return updated;
}

export async function softDeletePenalty(id: string) {
  await pool.query(
    `update drm.penalties set deleted_at = now(), updated_at = now()
     where id::text = $1::text and deleted_at is null`,
    [id],
  );
  return true;
}

/**
 * Void a penalty: a soft, audited cancellation distinct from delete. Sets the
 * lifecycle status to VOIDED (approval_status is preserved so the original
 * decision stays auditable) and records who/why. Returns the updated row, or
 * null if it was already voided/deleted (no-op — the route maps this to 409).
 */
export async function voidPenalty(id: string, voidedBy: string, reason: string) {
  const { rowCount } = await pool.query(
    `update drm.penalties
       set status = 'VOIDED', voided_by = $2::uuid, voided_at = now(),
           void_reason = $3, updated_at = now()
     where id::text = $1::text and deleted_at is null
       and coalesce(status, 'ACTIVE') <> 'VOIDED'`,
    [id, voidedBy, reason],
  );
  if (!rowCount) return null;
  const updated = await getPenaltyById(id);
  // Notify the employee the penalty recorded against them was voided.
  try {
    if (updated?.employeeId) {
      await NotificationService.notify({
        userId: updated.employeeId,
        message: `A penalty (${updated.penaltyHead}) recorded against you was voided.`,
        type: "INFO",
        targetUrl: "/drm/add-penalty",
      });
    }
  } catch { /* non-fatal */ }
  return updated;
}

export async function monthlyReport(opts: { month?: string; department?: string; employeeId?: string }) {
  const where: string[] = ["p.deleted_at is null"];
  const params: any[] = [];
  let i = 1;

  let month = opts.month;
  if (!month || !/^\d{4}-\d{2}$/.test(month)) {
    month = new Date().toISOString().slice(0, 7);
  }
  where.push(`to_char(p.penalty_date, 'YYYY-MM') = $${i++}`);
  params.push(month);

  if (opts.department) {
    where.push(`p.department = $${i++}`);
    params.push(opts.department);
  }
  if (opts.employeeId) {
    where.push(`p.employee_id::text = $${i++}::text`);
    params.push(opts.employeeId);
  }
  const whereSql = `where ${where.join(" and ")}`;
  // Money aggregates exclude VOIDED penalties so reported liability is honest;
  // the records list keeps voided rows (with status) for full visibility.
  const whereSqlActive = `${whereSql} and coalesce(p.status,'ACTIVE') <> 'VOIDED'`;

  const totals = await pool.query(
    `select count(*)::int as "totalPenalties", coalesce(sum(p.amount),0) as "totalAmount"
     ${ROW_JOINS} ${whereSqlActive}`,
    params,
  );
  const byDepartment = await pool.query(
    `select coalesce(p.department,'(none)') as department, count(*)::int as count, coalesce(sum(p.amount),0) as amount
     ${ROW_JOINS} ${whereSqlActive} group by p.department order by amount desc`,
    params,
  );
  const byEmployee = await pool.query(
    `select p.employee_id as "employeeId", coalesce(e.full_name,e.name,e.email) as name,
            count(*)::int as count, coalesce(sum(p.amount),0) as amount
     ${ROW_JOINS} ${whereSqlActive} group by p.employee_id, e.full_name, e.name, e.email order by amount desc`,
    params,
  );
  const byPenaltyHead = await pool.query(
    `select p.penalty_head as "penaltyHead", count(*)::int as count, coalesce(sum(p.amount),0) as amount
     ${ROW_JOINS} ${whereSqlActive} group by p.penalty_head order by amount desc`,
    params,
  );
  const records = await pool.query(
    `select ${ROW_SELECT} ${ROW_JOINS} ${whereSql} order by p.penalty_date desc, p.created_at desc`,
    params,
  );

  return {
    month,
    department: opts.department ?? null,
    totalPenalties: Number(totals.rows[0]?.totalPenalties) || 0,
    totalAmount: Number(totals.rows[0]?.totalAmount) || 0,
    byDepartment: byDepartment.rows,
    byEmployee: byEmployee.rows,
    byPenaltyHead: byPenaltyHead.rows,
    records: records.rows,
  };
}

// ─── Integration helpers (for Increment / Performance modules) ───────────────
// Ready for future integration: returns approved-penalty discipline data for an
// employee over a date range. Counts/sums only APPROVED, non-deleted penalties.
export async function getPenaltySummaryForEmployee(employeeId: string, startDate?: string, endDate?: string) {
  const where: string[] = ["deleted_at is null", "coalesce(status, 'ACTIVE') <> 'VOIDED'", "approval_status = 'APPROVED'", "employee_id::text = $1::text"];
  const params: any[] = [employeeId];
  let i = 2;
  if (startDate) { where.push(`penalty_date >= $${i++}`); params.push(startDate); }
  if (endDate) { where.push(`penalty_date <= $${i++}`); params.push(endDate); }
  const { rows } = await pool.query(
    `select count(*)::int as "penaltyCount", coalesce(sum(amount),0) as "totalAmount"
       from drm.penalties where ${where.join(" and ")}`,
    params,
  );
  return {
    penaltyCount: Number(rows[0]?.penaltyCount) || 0,
    totalAmount: Number(rows[0]?.totalAmount) || 0,
  };
}

export async function getPenaltyRecordsForEmployee(employeeId: string, startDate?: string, endDate?: string) {
  const where: string[] = ["p.deleted_at is null", "p.employee_id::text = $1::text"];
  const params: any[] = [employeeId];
  let i = 2;
  if (startDate) { where.push(`p.penalty_date >= $${i++}`); params.push(startDate); }
  if (endDate) { where.push(`p.penalty_date <= $${i++}`); params.push(endDate); }
  const { rows } = await pool.query(
    `select ${ROW_SELECT} ${ROW_JOINS} where ${where.join(" and ")} order by p.penalty_date desc`,
    params,
  );
  return rows;
}
