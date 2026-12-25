# Supported Shop Types

**MyTownCart Billing** is a general-purpose retail point-of-sale (POS), invoicing,
and inventory application. It fits shops that bill products or counter items,
track stock, print thermal receipts or A4 GST invoices, and manage customers and
suppliers.

## 1. Best Fit (Ready Out of the Box)

These businesses can use MyTownCart Billing immediately with no workarounds:

| Shop Type | Key Features Used |
|---|---|
| **Supermarkets & Mini-Marts** | Barcode scanning, fast keyboard POS, hold/resume bills, split payments, customer loyalty, multi-counter LAN mode, cashier PIN roles, day-end Z-reports *(note: no direct weighing-scale hardware integration yet; enter weight manually or use pre-printed weight barcodes)* |
| **Grocery / Kirana & Provision Stores** | Loose `kg` / `L` decimal quantities (up to 3 decimals), MRP & selling price, customer credit (khata) & payment collection, suppliers & purchase stock-in, low-stock alerts |
| **Departmental & General Stores** | Categories, CSV catalog import/export, stock audits, profit & GST reports |
| **Fruits, Vegetables, Dairy & Meat Shops** | Weight (`kg`) and volume (`L`) decimal billing, quick counter checkout, 58 mm / 80 mm receipts |
| **Clothing, Textiles, Garments & Footwear** | Multi-variant items (e.g. Size / Color), printable barcode labels, exchanges/returns via credit notes |
| **Bakeries, Sweet Shops, Juice Bars & Tea/Coffee Counters** | Fast counter billing, discounts, thermal receipt printing, day-end cash reconciliation |
| **Stationery, Bookstores & Office Supplies** | Barcode catalog, A4 invoices (GST grid & Modern templates), GST / HSN & GSTR-1 exports |
| **Hardware, Electrical, Plumbing & Paint Shops** | Count + weight/volume units, B2B customer GSTIN, A4 tax invoices, purchase tracking |
| **Cosmetics, Fancy, Gift & Toy Stores** | Product photos, categories, barcode labels, MyTownCart online catalog sync |
| **Mobile Accessories & General Electronics** | Barcode billing, MRP/discounts, supplier purchases, stock movement history |
| **Pet Shops, Agro / Seeds / Fertilizer & Home-Needs Stores** | Weight/count billing, customer credit accounts, GST reporting |

## 2. Partial Fit (Works for Billing, Missing Niche Workflows)

These shops can use the app for everyday billing and stock, with noted limits:

| Shop Type | What Works | What Is Missing |
|---|---|---|
| **Medical / Pharmacy Stores** | Batch numbers and expiry dates on purchases, automatic expired-batch blocking and near-expiry warnings at POS, HSN & GST invoicing | Schedule H/H1 prescription registers, doctor/patient fields on bills, strip-to-tablet unit conversion |
| **Mobile Phones, Appliances & Computer Stores** | GST A4 invoices, stock tracking, supplier purchases, returns | Per-unit **IMEI / serial-number** tracking for warranty |
| **Small Cafes, Mess & Fast-Food Hotels (Counter / Takeaway)** | Fast counter checkout, 58 mm / 80 mm receipts, *Hold Bill* for a few open orders | **KOT (Kitchen Order Ticket)** printing, table management, recipe/ingredient stock deduction |
| **Salons, Tailors & Repair Shops** | Billing services as count items, customer records, thermal/A4 receipts | Appointment scheduling, job cards, repair status tracking |

## 3. Not Recommended Yet (Requires Dedicated Modules)

These verticals need specialized workflows that are not part of MyTownCart Billing:

- **Full Dine-In Restaurants, Bars & Cafes** — requires table layout/management, waiter order entry, KOT kitchen routing, and split-by-table billing.
- **Lodging Hotels, Resorts & Hostels** — requires room inventory, check-in/check-out, night-rate folio billing, and housekeeping workflows.
- **Jewelry Shops** — requires live gold/silver rate pricing, wastage, making charges, and stone-weight calculations.
- **Petrol Bunks, Optical Labs & Diagnostic Clinics** — requires industry-specific meter, prescription, or lab-report billing workflows.

## Feature Reference

For details on how each supported workflow works, see:

- [Screens and workflows](SCREENS.md)
- [Data model](DATA-MODEL.md)
- [Shop operator & pilot guide](PILOT.md)
