/** Old DRM / Add Customer page: only red-star fields required to create a lead. */
export function validateMinimalAddCustomer(data: {
  companyName?: string;
  title?: string;
  accountName?: string;
  personName?: string;
  email?: string;
  mobile?: string;
  phone?: string;
}): string | null {
  if (!data.companyName?.trim()) return "Company name is required";
  if (!data.title?.trim()) return "Title is required";
  if (!(data.accountName?.trim() || data.personName?.trim())) {
    return "Account holder name is required";
  }
  if (!data.email?.trim()) return "Email is required";
  if (!data.mobile?.trim() && !data.phone?.trim()) return "Mobile number is required";
  return null;
}

export function buildSalesCustomerBody(data: Record<string, unknown>) {
  const accountHolder = String(data.accountName || data.personName || "").trim();
  const mobile = String(data.mobile || "").trim();
  const phone = String(data.phone || "").trim();
  const email = String(data.email || "").trim().toLowerCase();
  const region = String(data.country || data.region || "Pakistan").trim();

  return {
    company: String(data.companyName || "").trim(),
    accountHolder,
    email,
    emails: email ? [email] : [],
    phone: phone || mobile || "",
    mobile: mobile || undefined,
    mobiles: mobile ? [mobile] : [],
    title: data.title || undefined,
    personName: data.personName || undefined,
    ntn: data.ntn || undefined,
    cnic: data.cnic || undefined,
    website: data.website || undefined,
    designation: data.designation || undefined,
    lastNote: data.comment || undefined,
    rcLink: data.rcLink || undefined,
    source: data.source || undefined,
    grade: data.grade || "C",
    stage: data.status || "New",
    region,
    country: data.country || region,
    city: data.city || undefined,
    address: data.address || undefined,
    companyType: data.companyType || undefined,
    crmId: data.crmId || undefined,
    crmDate: data.crmDate || undefined,
    serviceTypes: Array.isArray(data.serviceTypes) ? data.serviceTypes : [],
    businessLine: data.businessLine || undefined,
    abType: data.ab || data.abType || undefined,
  };
}