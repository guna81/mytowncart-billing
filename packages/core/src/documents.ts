// SPDX-License-Identifier: Apache-2.0
/**
 * Printed documents: what can be shown, which layout draws it, and the trade
 * presets that set the switches. Pure data; the web app does the drawing.
 */

export const DOC_TYPES = ["receipt", "invoice", "creditNote", "proforma", "challan", "paymentReceipt"] as const;
export type DocType = (typeof DOC_TYPES)[number];

/** Exactly two layouts per document; the first is the default. */
export const DOC_TEMPLATES: Record<DocType, readonly [string, string]> = {
  receipt: ["compact", "detailed"],
  invoice: ["grid", "modern"],
  creditNote: ["simple", "detailed"],
  proforma: ["grid", "modern"],
  challan: ["grid", "simple"],
  paymentReceipt: ["slip", "page"],
};

export const DOC_TOGGLES = [
  "logo", "address", "phone", "gstin", "copyLabel",
  "hsn", "unit", "mrp", "discount", "batch", "serial", "customColumns", "prices",
  "taxBreakdown", "amountInWords", "changeBalance",
  "upiQr", "bankDetails", "terms", "signature", "seal", "thankYou", "cashier",
] as const;
export type DocToggle = (typeof DOC_TOGGLES)[number];

const HEADER: DocToggle[] = ["logo", "address", "phone", "gstin"];
const ITEMS: DocToggle[] = ["hsn", "unit", "mrp", "discount", "batch", "serial", "customColumns"];

/** The switches that mean something on each document. */
export const APPLICABLE_TOGGLES: Record<DocType, readonly DocToggle[]> = {
  receipt: [...HEADER, ...ITEMS, "taxBreakdown", "amountInWords", "changeBalance", "upiQr", "terms", "thankYou", "cashier"],
  invoice: [
    ...HEADER, "copyLabel", ...ITEMS, "taxBreakdown", "amountInWords", "changeBalance",
    "upiQr", "bankDetails", "terms", "signature", "seal", "thankYou", "cashier",
  ],
  creditNote: [...HEADER, "hsn", "unit", "taxBreakdown", "amountInWords", "signature", "seal"],
  proforma: [...HEADER, ...ITEMS, "taxBreakdown", "amountInWords", "upiQr", "bankDetails", "terms", "signature", "seal"],
  challan: [...HEADER, "hsn", "unit", "batch", "serial", "prices", "terms", "signature", "seal"],
  paymentReceipt: [...HEADER, "amountInWords", "signature", "seal", "thankYou"],
};

const OFF_BY_DEFAULT: readonly DocToggle[] = ["copyLabel", "mrp", "serial", "customColumns", "cashier", "prices"];

export type GstScheme = "regular" | "composition";

export interface BankDetails {
  accountName: string;
  bankName: string;
  accountNumber: string;
  ifsc: string;
}

export interface DocumentSettings {
  preset: PresetId;
  gstScheme: GstScheme;
  paperWidth: 58 | 80;
  upiId: string;
  bank: BankDetails;
  /** Printed under "Terms & Conditions"; empty prints nothing. */
  terms: string;
  /** Extra header lines, such as an FSSAI or drug licence number. */
  licenceText: string;
  /** Labels of extra fields asked for on each bill, such as "Table" or "Doctor". */
  billFields: string[];
  docs: Record<DocType, { template: string; toggles: Record<DocToggle, boolean> }>;
}

export const DOCUMENT_SETTINGS_KEY = "print.documents";

export const PRESET_IDS = ["general", "grocery", "repair", "mobile", "pharmacy", "restaurant", "jewellery"] as const;
export type PresetId = (typeof PRESET_IDS)[number];

interface Preset {
  on: DocToggle[];
  off: DocToggle[];
  billFields: string[];
  paperWidth: 58 | 80;
  receiptTemplate: "compact" | "detailed";
}

export const PRESETS: Record<PresetId, Preset> = {
  general: { on: [], off: [], billFields: [], paperWidth: 80, receiptTemplate: "compact" },
  grocery: { on: ["mrp", "unit"], off: ["hsn", "serial"], billFields: [], paperWidth: 58, receiptTemplate: "compact" },
  repair: {
    on: ["serial", "cashier", "customColumns"], off: ["mrp", "batch"],
    billFields: ["Device", "Job card no.", "Warranty"], paperWidth: 80, receiptTemplate: "detailed",
  },
  mobile: {
    on: ["serial", "mrp"], off: ["batch"],
    billFields: ["Warranty", "Exchange details"], paperWidth: 80, receiptTemplate: "detailed",
  },
  pharmacy: {
    on: ["batch", "mrp", "customColumns"], off: ["serial"],
    billFields: ["Patient", "Doctor"], paperWidth: 80, receiptTemplate: "detailed",
  },
  restaurant: {
    on: ["cashier"], off: ["hsn", "unit", "batch", "serial", "mrp"],
    billFields: ["Table / Token", "Order type"], paperWidth: 80, receiptTemplate: "compact",
  },
  jewellery: {
    on: ["customColumns", "unit"], off: ["mrp", "batch"],
    billFields: ["Gold rate today"], paperWidth: 80, receiptTemplate: "detailed",
  },
};

export function presetSettings(preset: PresetId, base?: DocumentSettings): DocumentSettings {
  const p = PRESETS[preset];
  const docs = {} as DocumentSettings["docs"];
  for (const type of DOC_TYPES) {
    const toggles = {} as Record<DocToggle, boolean>;
    for (const key of DOC_TOGGLES) {
      toggles[key] = p.on.includes(key) || (!p.off.includes(key) && !OFF_BY_DEFAULT.includes(key));
    }
    const template = type === "receipt" ? p.receiptTemplate : (base?.docs[type].template ?? DOC_TEMPLATES[type][0]);
    docs[type] = { template, toggles };
  }
  return {
    gstScheme: base?.gstScheme ?? "regular",
    upiId: base?.upiId ?? "",
    bank: base?.bank ?? { accountName: "", bankName: "", accountNumber: "", ifsc: "" },
    terms: base?.terms ?? "",
    licenceText: base?.licenceText ?? "",
    preset,
    paperWidth: p.paperWidth,
    billFields: [...p.billFields],
    docs,
  };
}

/** Saved settings merged over the defaults, so old or damaged values never break printing. */
export function parseDocumentSettings(raw: string | null | undefined): DocumentSettings {
  let saved: Partial<DocumentSettings> = {};
  try {
    const value: unknown = raw ? JSON.parse(raw) : {};
    if (value && typeof value === "object") saved = value as Partial<DocumentSettings>;
  } catch {
    saved = {};
  }
  const preset = PRESET_IDS.includes(saved.preset as PresetId) ? (saved.preset as PresetId) : "general";
  const out = presetSettings(preset);
  if (saved.gstScheme === "composition") out.gstScheme = "composition";
  if (saved.paperWidth === 58 || saved.paperWidth === 80) out.paperWidth = saved.paperWidth;
  for (const key of ["upiId", "terms", "licenceText"] as const) {
    if (typeof saved[key] === "string") out[key] = saved[key];
  }
  if (saved.bank && typeof saved.bank === "object") out.bank = { ...out.bank, ...saved.bank };
  if (Array.isArray(saved.billFields)) out.billFields = saved.billFields.filter((f) => typeof f === "string");
  for (const type of DOC_TYPES) {
    const doc = saved.docs?.[type];
    if (!doc) continue;
    if (DOC_TEMPLATES[type].includes(doc.template)) out.docs[type].template = doc.template;
    for (const key of DOC_TOGGLES) {
      if (typeof doc.toggles?.[key] === "boolean") out.docs[type].toggles[key] = doc.toggles[key];
    }
  }
  return out;
}

/** Switches a GST tax document may not turn off. */
export function lockedToggles(type: DocType, gstInvoice: boolean): readonly DocToggle[] {
  if (!gstInvoice || !(type === "invoice" || type === "receipt" || type === "creditNote")) return [];
  return ["gstin", "hsn", "taxBreakdown"];
}

export function effectiveToggles(
  settings: DocumentSettings,
  type: DocType,
  gstInvoice: boolean,
): Record<DocToggle, boolean> {
  const locked = lockedToggles(type, gstInvoice);
  const out = {} as Record<DocToggle, boolean>;
  for (const key of DOC_TOGGLES) {
    out[key] = APPLICABLE_TOGGLES[type].includes(key) && (locked.includes(key) || settings.docs[type].toggles[key]);
  }
  return out;
}

export function isValidUpiId(value: string): boolean {
  return /^[a-zA-Z0-9._-]{2,}@[a-zA-Z][a-zA-Z0-9.-]+$/.test(value.trim());
}

// --- GST place of supply ----------------------------------------------------

export const GST_STATES: Record<string, string> = {
  "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand",
  "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim",
  "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur", "15": "Mizoram", "16": "Tripura",
  "17": "Meghalaya", "18": "Assam", "19": "West Bengal", "20": "Jharkhand", "21": "Odisha",
  "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat", "26": "Dadra and Nagar Haveli and Daman and Diu",
  "27": "Maharashtra", "29": "Karnataka", "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu",
  "34": "Puducherry", "35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh",
  "38": "Ladakh", "97": "Other Territory",
};

export function stateCodeOfGstin(gstin: string | null | undefined): string {
  const code = (gstin ?? "").trim().slice(0, 2);
  return GST_STATES[code] ? code : "";
}

export function isInterState(shopGstin: string | null | undefined, placeOfSupply: string | undefined): boolean {
  const shop = stateCodeOfGstin(shopGstin);
  return Boolean(shop && placeOfSupply && GST_STATES[placeOfSupply] && placeOfSupply !== shop);
}

/** Rule 46: an unregistered buyer's name and address are required from this taxable value. */
export const BUYER_DETAILS_REQUIRED_PAISE = 5_000_000;

// --- Per-bill snapshot ------------------------------------------------------

export interface SnapshotLine {
  unit?: string;
  mrpPaise?: number;
  batchNo?: string;
  expiryDate?: string;
  serial?: string;
  attributes?: Record<string, string>;
}

/** Everything a reprint needs that the bill rows do not hold. Saved with the bill. */
export interface BillSnapshot {
  buyer?: { name: string; phone?: string; gstin?: string; address?: string };
  placeOfSupply?: string;
  gstScheme?: GstScheme;
  cashier?: string;
  tenderedPaise?: number;
  previousBalancePaise?: number;
  fields?: { label: string; value: string }[];
  /** Same order as the bill lines. */
  lines?: SnapshotLine[];
}

export function parseBillSnapshot(raw: string | null | undefined): BillSnapshot {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" ? (value as BillSnapshot) : {};
  } catch {
    return {};
  }
}
