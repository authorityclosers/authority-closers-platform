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

export const STARTER_TAG_VERSION = 1;
/** Stable creation commands retain customer renames and colours on repeat installs. */
export const STARTER_TAG_COMMANDS: Record<
  keyof typeof TAG_PACKS,
  Record<string, string>
> = {
  general: {
    "New enquiry": "790a3430-f891-52a1-94d4-8971b713df18",
    "High interest": "2004a2e6-a634-5f92-9401-2bd9699dbc94",
    "Needs follow-up": "961f6979-3abe-56ba-9672-94dd79de27aa",
  },
  property: {
    Buyer: "0f1eb232-fe80-570b-be88-8b758a41a8d6",
    Tenant: "d9226e3b-355c-5396-bc50-5a52d923050f",
    Investor: "bdd1630b-d57d-5f08-a466-70192697ec83",
    "Ready to move": "881460ba-c989-5d5e-a4a2-e25e81ac002c",
    "Site visit": "63fc7b67-e806-5ac4-b4d4-9d9c45bb98e1",
  },
  education: {
    "Course enquiry": "d0c8668c-e259-5ae5-aac9-13d0d170c075",
    Parent: "9386d10a-7a93-510e-b645-0756680535b7",
    Scholarship: "5c77bf9f-f588-5dbe-aa87-a69f92cd1ff2",
    Admission: "af519a29-a540-5fb6-9dfb-164a24ae1db0",
  },
  solar: {
    Home: "548a2cc1-434d-53f4-8ce9-3d56b29990fb",
    Business: "2c5320de-8b3d-58e7-aafb-f900e22b69da",
    "Survey needed": "837f1d8e-c4e1-515c-acfa-8fb188ba167c",
    "Quote sent": "59c75e8f-84e4-57af-bf80-2691f57390df",
  },
  clinics: {
    "New patient": "0aa1c403-9be0-57d3-b144-d3bd7d833a94",
    Appointment: "9c91860c-a5c5-50ea-85d9-451f19036043",
    "Follow-up": "3eb3b47c-d523-58a4-bf2e-05b2febb06dc",
  },
  services: {
    "Quote needed": "5cbef8c5-9e17-551f-9fea-f30f1b134e09",
    Appointment: "f89591bd-52ef-5761-bdeb-b0fc5c7a9190",
    "Repeat client": "292d38a7-f4d0-5b18-8a11-4232bde3db49",
  },
};
