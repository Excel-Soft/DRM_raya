// Replaces old DRM gm/daily_closing_status_update.php (23:15 Mon-Sat): dollar / cash closing for the
// current quarter (Pakistan date), 14 label/value pairs in the old order. Read-only.
//
// Figures come from the AB Report logic (GET /api/account/ab-report/stats, account-routes.ts):
// old-DRM rows by the old formulas (computeLegacyAbStats) + rows created in this app on top, for the
// current quarter (the AB Report's default range). Gap, Get Funds and In Hand Cash use the AB
// Report formulas:
//   SUM          = client payment + cheque + loan recovered + last closing
//   Cash In Hand = SUM - (total dollar PKR paid to buyers + refund)
//   Get Funds $  = max(0, SUM - total dollar PKR) / dollar rate
//   Gap $        = balance + martini not show + get funds - required
// Rows the AB Report has no figure for use the old daily-closing functions on the archived tables:
// Full Cash / Full Payment / Full Online Paid / Advance Loan / Partial / Partial Online Paid (split
// by payment method), Loan Recovered (webxl_recoverd_ab_payments), Webexcels Buy (buyer 55) and
// Pending Gm (open temp GMs by amount type). After Funds Gap keeps the old rule.
import { computeLegacyAbStats } from "../../services/ab-report-legacy.service";
import { catalogJob } from "./old-email-catalog";
import { LNUM, NOT_LEGACY, currentQuarter, fmtMoney, fmtNum, nextDay, readOnly, serialPool, toNum } from "./old-gm-shared";

const WEBEXCELS_BUYER = "55"; // old buyer_total_pkr_amount_received_history_dollar_by_user(.., 55)
const CASH_STATUSES = `('Cash Received', 'Online Paid', 'Customer Paid')`;
const NOT_LEGACY_BUY = NOT_LEGACY("dollar_buying", "b.id");

export const dailyClosingJob = catalogJob("daily_closing", async ({ now }) => {
  const { start, end } = currentQuarter(now);
  const endEx = nextDay(end);

  const r = await readOnly(async (c) => {
    const L = await computeLegacyAbStats(serialPool(c), start, end);
    // Old daily-closing functions that the AB Report does not split out (archived old-DRM rows)
    const old = (await c.query(
      `SELECT
         (SELECT coalesce(sum(${LNUM("amount")}), 0) FROM drm.webxl_verify_gm_effective
           WHERE acc_pay_status = 'Cash Received' AND acc_disc_status = 'Approved' AND left(create_date, 10) BETWEEN $1 AND $2
             AND (webxl_behalf NOT IN ('Installment', 'Delay') OR webxl_behalf IS NULL))::float8 AS full_cash,
         (SELECT coalesce(sum(${LNUM("amount")}), 0) FROM drm.webxl_verify_gm_effective
           WHERE acc_pay_status = 'Online Paid' AND acc_disc_status = 'Approved' AND left(create_date, 10) BETWEEN $1 AND $2
             AND (webxl_behalf NOT IN ('Installment', 'Delay') OR webxl_behalf IS NULL))::float8 AS full_online,
         (SELECT coalesce(sum(${LNUM("current_pkr")}), 0) FROM legacy_archive.webxl_verify_gm_delay_amount
           WHERE delay_dollar_status = 'Delay' AND acc_status = 'Paid' AND cash_status = 'Cash Received'
             AND current_pay_date BETWEEN $1 AND $2)::float8 AS advance_loan,
         (SELECT coalesce(sum(${LNUM("current_pkr")}), 0) FROM legacy_archive.webxl_verify_gm_delay_amount
           WHERE delay_dollar_status = 'Installment' AND acc_status = 'Paid' AND cash_status = 'Cash Received'
             AND current_pay_date BETWEEN $1 AND $2)::float8 AS partial_cash,
         (SELECT coalesce(sum(${LNUM("current_pkr")}), 0) FROM legacy_archive.webxl_verify_gm_delay_amount
           WHERE delay_dollar_status = 'Installment' AND acc_status = 'Paid' AND cash_status = 'Online Paid'
             AND current_pay_date BETWEEN $1 AND $2)::float8 AS partial_online,
         (SELECT coalesce(sum(${LNUM("dollar_balance")}), 0) FROM legacy_archive.webxl_recoverd_ab_payments
           WHERE recovery_type = 'Dollar' AND left(create_at, 10) BETWEEN $1 AND $2)::float8 AS loan_rec_usd,
         (SELECT coalesce(sum(${LNUM("pkr_balance")}), 0) FROM legacy_archive.webxl_recoverd_ab_payments
           WHERE recovery_type = 'Cash' AND left(create_at, 10) BETWEEN $1 AND $2)::float8 AS loan_rec_pkr,
         (SELECT coalesce(sum(${LNUM("dollars")}), 0) FROM legacy_archive.webxl_dollars_received_history
           WHERE btrim(buyer_main) = $3 AND show_ab = 'Show' AND buy_date BETWEEN $1 AND $2)::float8 AS we_buy_usd,
         (SELECT coalesce(sum(${LNUM("acc_pay_pkr")}), 0) FROM legacy_archive.webxl_dollars_received_history
           WHERE btrim(buyer_main) = $3 AND show_ab = 'Show' AND buy_date BETWEEN $1 AND $2)::float8 AS we_buy_pkr,
         (SELECT coalesce(sum(${LNUM("amount")}), 0) FROM legacy_archive.webxl_tem_gm
           WHERE amount_type = 'Dollar' AND ${LNUM("amount")} > 0 AND status NOT IN ('deleted', 'clear'))::float8 AS temp_usd,
         (SELECT coalesce(sum(${LNUM("amount")}), 0) FROM legacy_archive.webxl_tem_gm
           WHERE amount_type = 'Pkr' AND ${LNUM("amount")} > 0 AND status NOT IN ('deleted', 'clear'))::float8 AS temp_pkr`,
      [start, end, WEBEXCELS_BUYER])).rows[0];

    // Rows created in this app (same filters as the AB Report's own CTEs)
    const app = (await c.query(
      `WITH g AS (
         SELECT * FROM drm.gm_entries
          WHERE coalesce(is_deleted, false) = false AND created_at >= $1::date AND created_at < $2::date
            AND ${NOT_LEGACY("gm_entries", "gm_entries.id")}
       )
       , ga AS (
         -- Client payment is counted on the day Accounts approved the GM (see AB report client_stats).
         SELECT * FROM drm.gm_entries
          WHERE coalesce(is_deleted, false) = false
            AND coalesce(account_manager_approved_at, created_at) >= $1::date AND coalesce(account_manager_approved_at, created_at) < $2::date
            AND ${NOT_LEGACY("gm_entries", "gm_entries.id")}
       )
       SELECT
         -- Customer Paid is not Client Payment (AB report client_stats).
         (SELECT coalesce(sum(CASE WHEN g.payment_status = 'Customer Paid' THEN coalesce(g.extra_discount_pkr, 0) ELSE g.amount_pkr END), 0)
            FROM ga g WHERE g.status::text IN ('Approved', 'Completed') AND g.payment_status IN ${CASH_STATUSES}
             AND g.payment_status IS DISTINCT FROM 'Customer Paid'
             -- Partial GM: only received installments count (added below), not its whole amount.
             AND NOT (coalesce(g.is_partial_payment, 0) <> 0 AND coalesce(g.is_loan, 0) = 0))::float8 AS client_pkr,
         (SELECT coalesce(sum(amount_pkr), 0) FROM ga WHERE status::text IN ('Approved', 'Completed') AND payment_status = 'Cash Received'
             AND coalesce(is_loan, 0) = 0 AND coalesce(is_partial_payment, 0) = 0)::float8 AS full_cash,
         (SELECT coalesce(sum(amount_pkr), 0) FROM ga WHERE status::text IN ('Approved', 'Completed') AND payment_status = 'Online Paid'
             AND coalesce(is_loan, 0) = 0 AND coalesce(is_partial_payment, 0) = 0)::float8 AS full_online,
         (SELECT coalesce(sum(amount_usd), 0) FROM g WHERE status::text = 'Pending')::float8 AS required_usd,
         (SELECT coalesce(sum(extra_discount_usd), 0) FROM g WHERE status::text IN ('Approved', 'Completed'))::float8 AS ex_received,
         (SELECT coalesce(sum(g.extra_discount_usd), 0) FROM g
            JOIN drm.ab_payments ap ON ap.gm_drm_id = g.drm_id AND coalesce(ap.is_deleted, false) = false AND ap.status = 'paid'
           WHERE coalesce(g.extra_discount_usd, 0) > 0)::float8 AS ex_paid,
         -- Loan Recovered = receipts on LOAN GMs only; a Partial GM's installment is a client
         -- payment (old partial_cash / partial_online), split by how it was received.
         (SELECT coalesce(sum(CASE WHEN coalesce(r.amount_pkr, 0) > 0 THEN r.amount_pkr ELSE r.amount_usd * coalesce(r.dollar_rate, 0) END), 0)
            FROM drm.gm_partial_receipts r JOIN drm.gm_entries lg ON lg.id::text = r.gm_id AND coalesce(lg.is_loan, 0) <> 0
           WHERE r.receipt_date >= $1::date AND r.receipt_date < $2::date
             AND coalesce(r.method, '') NOT IN ('Extra Discount Paid', 'Customer Paid')
             AND ${NOT_LEGACY("gm_partial_receipts", "r.id")})::float8 AS recovery_pkr,
         (SELECT coalesce(sum(CASE WHEN coalesce(r.amount_pkr, 0) > 0 THEN r.amount_pkr ELSE r.amount_usd * coalesce(r.dollar_rate, 0) END)
                   FILTER (WHERE coalesce(r.method, '') <> 'Online Paid'), 0)
            FROM drm.gm_partial_receipts r JOIN drm.gm_entries lg ON lg.id::text = r.gm_id AND coalesce(lg.is_loan, 0) = 0
           WHERE r.receipt_date >= $1::date AND r.receipt_date < $2::date
             AND coalesce(r.method, '') NOT IN ('Extra Discount Paid', 'Customer Paid')
             AND ${NOT_LEGACY("gm_partial_receipts", "r.id")})::float8 AS partial_cash,
         (SELECT coalesce(sum(CASE WHEN coalesce(r.amount_pkr, 0) > 0 THEN r.amount_pkr ELSE r.amount_usd * coalesce(r.dollar_rate, 0) END)
                   FILTER (WHERE r.method = 'Online Paid'), 0)
            FROM drm.gm_partial_receipts r JOIN drm.gm_entries lg ON lg.id::text = r.gm_id AND coalesce(lg.is_loan, 0) = 0
           WHERE r.receipt_date >= $1::date AND r.receipt_date < $2::date
             AND ${NOT_LEGACY("gm_partial_receipts", "r.id")})::float8 AS partial_online,
         (SELECT coalesce(sum(dollar_amount), 0) FROM drm.dollar_buying b WHERE date >= $1::date AND date < $2::date AND ${NOT_LEGACY_BUY})::float8 AS buy_usd,
         (SELECT coalesce(sum(paid_pkr), 0) FROM drm.dollar_buying b WHERE date >= $1::date AND date < $2::date AND ${NOT_LEGACY_BUY})::float8 AS buy_paid_pkr,
         (SELECT coalesce(sum(dollar_amount) FILTER (WHERE martini = 'Not Show'), 0) FROM drm.dollar_buying b
           WHERE date >= $1::date AND date < $2::date AND ${NOT_LEGACY_BUY})::float8 AS martini_not_show_usd,
         (SELECT coalesce(sum(coalesce(pkr_amount, 0) - coalesce(paid_pkr, 0)), 0) FROM drm.dollar_buying b
           WHERE (coalesce(pkr_amount, 0) - coalesce(paid_pkr, 0) >= 1 AND coalesce(pay_status, '') <> 'Paid') AND date >= $1::date AND date < $2::date AND ${NOT_LEGACY_BUY})::float8 AS martini_pending_pkr,
         (SELECT coalesce(sum(amount), 0) FROM drm.refund_gm_entries rf WHERE lower(status) = 'approved'
             AND created_at >= $1::date AND created_at < $2::date AND ${NOT_LEGACY("refund_gm_entries", "rf.id")})::float8 AS refund_pkr,
         (SELECT coalesce(sum(t.amount) FILTER (WHERE t.amount_type = 'Dollar'), 0) FROM drm.temp_gm_entries t
           WHERE coalesce(t.is_deleted, false) = false AND t.amount > 0 AND coalesce(t.status, '') NOT IN ('deleted', 'clear')
             AND ${NOT_LEGACY("temp_gm_entries", "t.id")})::float8 AS temp_usd,
         (SELECT coalesce(sum(t.amount) FILTER (WHERE t.amount_type = 'Pkr'), 0) FROM drm.temp_gm_entries t
           WHERE coalesce(t.is_deleted, false) = false AND t.amount > 0 AND coalesce(t.status, '') NOT IN ('deleted', 'clear')
             AND ${NOT_LEGACY("temp_gm_entries", "t.id")})::float8 AS temp_pkr`,
      [start, endEx])).rows[0];

    // Cheques created in this app: "used" once any office expense references the cheque (AB Report rule)
    const cheques = (await c.query(
      `SELECT coalesce(sum(c.amount) FILTER (WHERE coalesce(oe.used, 0) > 0), 0)::float8 AS used,
              coalesce(sum(c.amount) FILTER (WHERE c.cheque_type = 'Closing' AND coalesce(oe.used, 0) > 0), 0)::float8 AS closing_used
         FROM drm.cheques c
         LEFT JOIN (SELECT cheque_number, sum(amount) AS used FROM drm.office_expenses
                     WHERE cheque_number IS NOT NULL GROUP BY cheque_number) oe
           ON oe.cheque_number = c.cheque_number OR oe.cheque_number = c.id::text
        WHERE c.cheque_date >= $1::date AND c.cheque_date < $2::date AND ${NOT_LEGACY("cheques", "c.id")}`,
      [start, endEx])).rows[0];
    const lastClosing = (await c.query(
      `SELECT snapshot FROM drm.ab_closing_history WHERE hod_dep_status = 'Verified' ORDER BY closing_date DESC LIMIT 1`)).rows[0];
    return { L, old, app, cheques, lastClosingCash: toNum(lastClosing?.snapshot?.cashInHand) };
  });

  const { L, old, app, cheques } = r;
  const v = (x: unknown) => toNum(x);
  const r2 = (x: number) => Math.round(x * 100) / 100;

  // --- AB Report figures (old-DRM rows + rows created in this app) ---
  const balanceCurrent = L.balanceCurrent.amount;
  const balanceLast = L.balanceLast.amount;
  const balance = balanceCurrent + balanceLast;
  const required = L.requiredFull.amount + L.requiredPartial.amount + v(app.required_usd);
  const clientPkr = v(app.client_pkr) + v(app.partial_cash) + v(app.partial_online) + Math.round(L.clientFull.amount + L.clientLoanFirst.amount + L.clientPartial.amount);
  const chequePkr = v(cheques.used) + L.chequeUsed.amount;
  const recoveryPkr = v(app.recovery_pkr) + L.loanRecovered.amount;
  const lastClosingPkr = v(cheques.closing_used) + L.closingChequeUsed.amount + r.lastClosingCash;
  const sumPkr = clientPkr + chequePkr + recoveryPkr + lastClosingPkr;
  const totalDollarPkr = v(app.buy_paid_pkr) + L.totalDollarPkr;
  const refundPkr = v(app.refund_pkr) + L.refund;
  const cashInHand = sumPkr - totalDollarPkr - refundPkr;
  const rate = L.dollarRate > 0 ? L.dollarRate : 0;
  const getFunds = rate ? Math.max(0, sumPkr - totalDollarPkr) / rate : 0;
  const martiniNotShow = v(app.martini_not_show_usd) + L.martiniNotShow.amount;
  const gap = balance + martiniNotShow + getFunds - required;
  // old: (current quarter balance - required) > 0 ? -getFunds : getFunds
  const afterFundsGap = r2(balanceCurrent) - r2(required) > 0 ? -getFunds : getFunds;

  // --- Old daily-closing split figures (+ the same kind of rows created in this app) ---
  const fullPayment = v(old.full_cash) + v(app.full_cash);
  const fullOnline = v(old.full_online) + v(app.full_online);
  const advanceLoan = v(old.advance_loan);
  const partialCash = v(old.partial_cash) + v(app.partial_cash);
  const partialOnline = v(old.partial_online) + v(app.partial_online);
  const fullCash = fullPayment + advanceLoan + partialCash + partialOnline;

  const usd = (x: number) => `$ ${fmtMoney(r2(x))}`;
  const pkr = (x: number) => `PKR ${fmtNum(Math.round(x))}`;
  const pairs: [string, string, string, string][] = [
    ["Total Available Balance", usd(balance), "In Hand Cash", pkr(cashInHand)],
    ["Current Quarter", usd(balanceCurrent), "Full Cash", pkr(fullCash)],
    ["Last Quarter", usd(balanceLast), "Full Payment", pkr(fullPayment)],
    ["Required To Pay", usd(required), "Full Online Paid", pkr(fullOnline)],
    ["Gap", usd(gap), "Advance Loan", pkr(advanceLoan)],
    ["Get Funds", usd(getFunds), "Partial", pkr(partialCash)],
    ["After Funds Gap", usd(afterFundsGap), "Partial Online Paid", pkr(partialOnline)],
    ["Extra Discount Paid", usd(L.extraDiscountPaid.amount + v(app.ex_paid)), "Cheque Amount", pkr(chequePkr)],
    ["Extra Discount Received", usd(L.extraDiscount.amount + v(app.ex_received)), "Martini Pending", pkr(L.martiniPending.amount + v(app.martini_pending_pkr))],
    ["Current Quarter Buy", usd(L.buy.amount + v(app.buy_usd)), "Current Quarter Buy", pkr(totalDollarPkr)],
    ["Loan Recovered", usd(v(old.loan_rec_usd)), "Loan Recovered", pkr(v(old.loan_rec_pkr))],
    ["Company Recovery", usd(L.pendingRecovery.usd), "Company Recovery", pkr(L.pendingRecovery.pkr)],
    ["Webexcels Buy", usd(v(old.we_buy_usd)), "Webexcels Buy", pkr(v(old.we_buy_pkr))],
    ["Pending Gm", usd(v(old.temp_usd) + v(app.temp_usd)), "Pending Gm", pkr(v(old.temp_pkr) + v(app.temp_pkr))],
  ];
  // Old-formula values, for comparison in Run History only
  const oldGap = r2(balance) - r2(required);
  const oldInHand = fullCash - (L.totalDollarPkr - v(old.we_buy_pkr));
  return {
    messages: [{
      data: {
        period: { start, end },
        rows: pairs.map(([label, value, cashLabel, cashValue]) => ({ label, value, cashLabel, cashValue })),
      },
    }],
    summary: `${start}..${end}: balance ${usd(balance)}, required ${usd(required)}, gap ${usd(gap)} (old formula ${usd(oldGap)}), `
      + `get funds ${usd(getFunds)}, cash in hand ${pkr(cashInHand)} (old formula ${pkr(oldInHand)})`,
  };
});
