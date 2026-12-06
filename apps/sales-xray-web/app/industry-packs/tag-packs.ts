/** Optional starter labels. Lead data and workflows stay the same in every industry. */
export const TAG_PACKS = {
  general: {
    label: "General",
    tags: ["New enquiry", "High interest", "Needs follow-up"],
  },
  property: {
    label: "Real estate",
    tags: ["Buyer", "Tenant", "Investor", "Ready to move", "Site visit"],
  },
  education: {
    label: "Education",
    tags: ["Course enquiry", "Parent", "Scholarship", "Admission"],
  },
  solar: {
    label: "Solar",
    tags: ["Home", "Business", "Survey needed", "Quote sent"],
  },
  clinics: {
    label: "Clinics",
    tags: ["New patient", "Appointment", "Follow-up"],
  },
  services: {
    label: "Services",
    tags: ["Quote needed", "Appointment", "Repeat client"],
  },
} as const;
