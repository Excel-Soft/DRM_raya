import { normalizeRole } from "@/lib/role-utils";

// Attributes page: everyone who can open it may add / edit; only admin and HOD tiers
// may delete (backend enforces the same lists: server/utils/attribute-roles.ts).
const DELETE_ROLES = new Set(["admin", "super_admin", "super_hod", "hod"]);

export function canDeleteAttributes(): boolean {
    if (typeof window === "undefined") return false;
    return DELETE_ROLES.has(normalizeRole(sessionStorage.getItem("userRole")));
}

export const DELETE_NOT_ALLOWED_TITLE = "Only Admin and HOD can delete";
