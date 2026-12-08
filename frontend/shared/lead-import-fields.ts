/**
 * Legacy DRM lead Excel import columns (same as old system upload sheet).
 * Used for downloadable template + auto column mapping on preview/commit.
 */

/** Header row exactly as legacy XLS (column J is intentionally blank). */
export const LEGACY_LEAD_IMPORT_HEADERS: string[] = [
  "company",
  "gm",
  "country",
  "mobile_number",
  "city",
  "address",
  "company_Type",
  "person_name",
  "cinc",
  "",
  "ntn",
  "website",
  "email",
  "phone_no",
  "ceo",
  "rc_link",
  "source",
  "grade",
  "gm_date",
  "years",
  "comments",
  "tags",
];

export const LEGACY_LEAD_IMPORT_EXAMPLE_ROW: string[] = [
  "new Lead",
  "GM",
  "pk",
  "3422502488",
  "Sialkot",
  "1/533, Abbott Road",
  "Exporter",
  "YouUHnis",
  "3445455523450",
  "",
  "184455009",
  "www.example.com",
  "marketing@example.com",
  "524555247",
  "Director",
  "Alibaba",
  "Old Accout",
  "A+",
  "2005-11-02",
  "17",
  "Happy customer",
  "test1,test2",
];

export type LeadImportCanonicalField =
  | "companyName"
  | "gm"
  | "country"
  | "mobile"
  | "city"
  | "address"
  | "companyType"
  | "personName"
  | "cnic"
  | "ntn"
  | "website"
  | "email"
  | "phone"
  | "designation"
  | "rcLink"
  | "source"
  | "grade"
  | "gmDate"
  | "years"
  | "notes"
  | "tags"
  | "assignedUser"
  | "serviceInterest";

export const LEAD_IMPORT_FIELD_ALIASES: Record<LeadImportCanonicalField, string[]> = {
  companyName: [
    "company",
    "company name",
    "companyname",
    "organization",
    "organisation",
    "org",
    "business",
    "business name",
  ],
  gm: ["gm", "gm package", "package", "gm type"],
  country: ["country", "nation", "region"],
  mobile: [
    "mobile_number",
    "mobile number",
    "mobile",
    "cell",
    "whatsapp",
    "primary mobile",
  ],
  city: ["city", "town"],
  address: ["address", "street", "location"],
  companyType: ["company_type", "company type", "companytype", "type"],
  personName: [
    "person_name",
    "person name",
    "contact person",
    "contact",
    "contact name",
    "full name",
    "name",
    "account holder",
  ],
  cnic: ["cinc", "cnic", "nic", "id card"],
  ntn: ["ntn", "tax ntn", "tax id"],
  website: ["website", "web site", "url", "site"],
  email: ["email", "e-mail", "mail", "email address"],
  phone: [
    "phone_no",
    "phone no",
    "phone",
    "contact number",
    "phone number",
    "landline",
    "contact no",
    "tel",
  ],
  designation: ["ceo", "designation", "title", "job title"],
  rcLink: ["rc_link", "rc link", "rc", "alibaba link"],
  source: ["source", "lead source"],
  grade: ["grade", "customer grade", "lead grade"],
  gmDate: ["gm_date", "gm date", "crm date", "crmdate", "create date"],
  years: ["years", "year", "years in business"],
  notes: ["comments", "comment", "notes", "note", "remarks", "description"],
  tags: ["tags", "tag", "labels"],
  assignedUser: [
    "assigned user",
    "assigned to",
    "owner",
    "assigned",
    "salesperson",
    "executive",
    "assigned user optional",
  ],
  serviceInterest: [
    "service/product interest",
    "service interest",
    "product interest",
    "service",
    "product",
    "interest",
    "services",
    "service/product",
  ],
};

/** Mapping UI + documentation labels (legacy header where applicable). */
export const LEAD_IMPORT_UI_FIELDS: { key: LeadImportCanonicalField; label: string; required?: boolean }[] = [
  { key: "companyName", label: "company", required: true },
  { key: "gm", label: "gm" },
  { key: "country", label: "country" },
  { key: "mobile", label: "mobile_number" },
  { key: "city", label: "city" },
  { key: "address", label: "address" },
  { key: "companyType", label: "company_Type" },
  { key: "personName", label: "person_name" },
  { key: "cnic", label: "cinc" },
  { key: "ntn", label: "ntn" },
  { key: "website", label: "website" },
  { key: "email", label: "email" },
  { key: "phone", label: "phone_no" },
  { key: "designation", label: "ceo" },
  { key: "rcLink", label: "rc_link" },
  { key: "source", label: "source" },
  { key: "grade", label: "grade" },
  { key: "gmDate", label: "gm_date" },
  { key: "years", label: "years" },
  { key: "notes", label: "comments" },
  { key: "tags", label: "tags" },
  { key: "serviceInterest", label: "service/product (optional)" },
  { key: "assignedUser", label: "assigned user (optional)" },
];

export type LeadImportCanonicalRow = Record<LeadImportCanonicalField, string>;

export function emptyLeadImportRow(): LeadImportCanonicalRow {
  return {
    companyName: "",
    gm: "",
    country: "",
    mobile: "",
    city: "",
    address: "",
    companyType: "",
    personName: "",
    cnic: "",
    ntn: "",
    website: "",
    email: "",
    phone: "",
    designation: "",
    rcLink: "",
    source: "",
    grade: "",
    gmDate: "",
    years: "",
    notes: "",
    tags: "",
    assignedUser: "",
    serviceInterest: "",
  };
}