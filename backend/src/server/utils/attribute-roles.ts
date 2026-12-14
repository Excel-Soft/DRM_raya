// Attributes page (DRM Setting -> Attributes) write access.
// Add / edit: every role that can open the page (DRM Setting menu: admin, account_manager,
// hod; plus the full-access roles). Delete: admin and HOD tiers only.
export const ATTRIBUTE_WRITE_ROLES = ["admin", "super_admin", "super_hod", "hod", "account_manager"];
export const ATTRIBUTE_DELETE_ROLES = ["admin", "super_admin", "super_hod", "hod"];
