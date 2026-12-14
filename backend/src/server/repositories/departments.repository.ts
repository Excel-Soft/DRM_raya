import { pool } from "../db";

export interface Department {
  id: string;
  code: string;
  name: string;
  email: string | null;
  isActive: boolean;
  sortOrder: number;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

function mapRow(row: any): Department {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    email: row.email ?? null,
    isActive: row.is_active,
    sortOrder: row.sort_order,
    createdBy: row.created_by ?? null,
    updatedBy: row.updated_by ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface DepartmentInput {
  code: string;
  name: string;
  email?: string | null;
  isActive?: boolean;
  sortOrder?: number;
}

class DepartmentsRepository {
  async list(includeInactive: boolean): Promise<Department[]> {
    const where = includeInactive ? "true" : "is_active = true";
    const { rows } = await pool.query(
      `SELECT id, code, name, email, is_active, sort_order, created_at, updated_at
       FROM drm.departments
       WHERE ${where}
       ORDER BY sort_order ASC, name ASC`,
    );
    return rows.map(mapRow);
  }

  async findByName(name: string): Promise<Department | null> {
    const { rows } = await pool.query(
      `SELECT id, code, name, email, is_active, sort_order, created_at, updated_at
       FROM drm.departments
       WHERE lower(name) = lower($1)
       LIMIT 1`,
      [name],
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  async findByCode(code: string): Promise<Department | null> {
    const { rows } = await pool.query(
      `SELECT id, code, name, email, is_active, sort_order, created_at, updated_at
       FROM drm.departments
       WHERE lower(code) = lower($1)
       LIMIT 1`,
      [code],
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  async create(data: DepartmentInput, _userId: string | null): Promise<Department> {
    const { rows } = await pool.query(
      `INSERT INTO drm.departments (code, name, is_active, sort_order, email)
       VALUES ($1, $2, COALESCE($3, true), COALESCE($4, 0), $5)
       RETURNING id, code, name, email, is_active, sort_order, created_at, updated_at`,
      [data.code.trim(), data.name.trim(), data.isActive, data.sortOrder, data.email?.trim() || null],
    );
    return mapRow(rows[0]);
  }

  async update(id: string, data: Partial<DepartmentInput>, _userId: string | null): Promise<Department | null> {
    const fields: string[] = [];
    const params: any[] = [];
    let i = 1;
    if (data.code !== undefined) {
      fields.push(`code = $${i++}`);
      params.push(data.code.trim());
    }
    if (data.name !== undefined) {
      fields.push(`name = $${i++}`);
      params.push(data.name.trim());
    }
    if (data.email !== undefined) {
      fields.push(`email = $${i++}`);
      params.push(data.email?.trim() || null);
    }
    if (data.isActive !== undefined) {
      fields.push(`is_active = $${i++}`);
      params.push(data.isActive);
    }
    if (data.sortOrder !== undefined) {
      fields.push(`sort_order = $${i++}`);
      params.push(data.sortOrder);
    }
    fields.push(`updated_at = now()`);

    if (fields.length === 1) return this.findById(id);

    params.push(id);
    const { rows } = await pool.query(
      `UPDATE drm.departments SET ${fields.join(", ")}
       WHERE id = $${i}
       RETURNING id, code, name, email, is_active, sort_order, created_at, updated_at`,
      params,
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  async findById(id: string): Promise<Department | null> {
    const { rows } = await pool.query(
      `SELECT id, code, name, email, is_active, sort_order, created_at, updated_at
       FROM drm.departments WHERE id = $1`,
      [id],
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  async softDelete(id: string, _userId: string | null): Promise<boolean> {
    const { rowCount } = await pool.query(`DELETE FROM drm.departments WHERE id = $1`, [id]);
    return (rowCount ?? 0) > 0;
  }

  /** Count of service catalog rows (any of the 3 levels) still referencing this code, as either an Allowed Department or the Project Department. */
  async countServiceReferences(code: string): Promise<number> {
    const { rows } = await pool.query(
      `SELECT
         (SELECT count(*) FROM drm.services WHERE route_departments @> ARRAY[$1]::text[] OR project_department = $1) +
         (SELECT count(*) FROM drm.service_subservices WHERE route_departments @> ARRAY[$1]::text[] OR project_department = $1) +
         (SELECT count(*) FROM drm.service_sub_subservices WHERE route_departments @> ARRAY[$1]::text[] OR project_department = $1)
         AS total`,
      [code],
    );
    return Number(rows[0]?.total ?? 0);
  }
}

export const departmentsRepository = new DepartmentsRepository();
