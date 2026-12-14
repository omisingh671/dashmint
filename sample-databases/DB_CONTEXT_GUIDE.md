# DashMint Sample Complex Databases & Domain Rulesets

Import any of these 3 `.sql` files into MySQL (`127.0.0.1:3306`), or connect directly (already loaded in local MySQL):

1. [02_saas_subscription_billing.sql](02_saas_subscription_billing.sql) -> Database: `sample_saas_billing` (13 tables)
2. [03_hospital_clinical_ops.sql](03_hospital_clinical_ops.sql) -> Database: `sample_hospital_hms` (12 tables)
3. [04_omnichannel_retail_erp.sql](04_omnichannel_retail_erp.sql) -> Database: `sample_omnichannel_retail` (16 tables)

---

## DB Contexts to Paste in Rulesets & DB Context

### 1) `sample_saas_billing` (B2B SaaS Subscription, Metering & Multi-Currency Billing)
```text
HIDDEN_COLUMNS=api_secret,webhook_token,password_hash,otp_code

TABLE DESCRIPTIONS:
- organizations: SaaS customer accounts.
  FILTER: Always add WHERE organizations.is_deleted = 0
- plans: Subscription pricing tiers.
  FILTER: Always add WHERE plans.is_active = 1
  KEY COLUMNS:
    final_price — actual billed plan price. ALWAYS use this, never use list_price.
- plan_feature_map: Feature entitlement mappings.
  FILTER: Always add WHERE plan_feature_map.deleted_at IS NULL
- invoices: Customer invoices (USD, INR, EUR).
  FILTER: Always add WHERE invoices.status != 'VOID'
  Net invoice revenue = gross_amount - refund_amount.
  Group or filter by currency_code when aggregating amounts.
- invoice_payments: 1:N partial/retry payments per invoice (enable Pre-aggregate 1:N join when counting invoices alongside paid_amount).
- daily_seat_snapshots: Daily point-in-time rolling snapshot by snapshot_date (non-additive across dates).
```

### 2) `sample_hospital_hms` (Multi-Specialty Hospital Clinical, Pharmacy & Claims Ops)
```text
HIDDEN_COLUMNS=ssn_last4,phone_secret_pin

TABLE DESCRIPTIONS:
- patients: Registered patients.
  FILTER: Always add WHERE patients.is_deleted = 0
- doctors: Attending physicians.
  FILTER: Always add WHERE doctors.is_deleted = 0
- encounter_diagnoses: Encounter ICD mappings.
  FILTER: Always add WHERE encounter_diagnoses.deleted_at IS NULL
- hospital_bills: Patient & insurer billing.
  FILTER: Always add WHERE hospital_bills.billing_status != 'CANCELLED'
  Net bill amount = billed_amount - discount_amount.
- encounters: Has two date roles (admission_date vs discharge_date).
- insurance_claims: Logically links payer_code -> insurance_payers.payer_code without a declared FK (use Smart Missing-Relation Finder).
- ward_daily_occupancy: Daily rolling bed snapshot by occupancy_date.
```

### 3) `sample_omnichannel_retail` (Omnichannel Retail, Warehouse Inventory & Logistics ERP)
```text
HIDDEN_COLUMNS=password_salt,api_token

TABLE DESCRIPTIONS:
- products: Retail SKU catalog.
  FILTER: Always add WHERE products.is_disabled = 0
  KEY COLUMNS:
    unit_selling_price — actual retail price. ALWAYS use this, never use list_price.
- product_variants: Variant stock availability (`status = 'ACTIVE'`, `is_deleted = 0`). Use EXISTS availability on products and exempt historical joins from orders/order_items.
- orders: Omnichannel customer orders.
  FILTER: Always add WHERE orders.order_status != 'CANCELLED'
- order_items: Line items; net revenue = line_total - discount_amount.
- shipments: 1:N split shipments per order (enable Pre-aggregate 1:N join with orders).
- promo_tags: Promotional tags.
  FILTER: Always add WHERE promo_tags.deleted_at IS NULL
    BOGO -> promo_tags.name = 'BOGO'
    BF -> promo_tags.name = 'BF'
- product_promo_map: Product promo links.
  FILTER: Always add WHERE product_promo_map.deleted_at IS NULL
- warehouse_daily_stock: Daily rolling inventory snapshot by snapshot_date.
```
