import type { CaptureMethod } from './carrierCapture'

export type Role = 'superadmin' | 'admin' | 'user'
export type Status = 'active' | 'inactive'

export type SupportedLanguage = 'en' | 'es' | 'fr' | 'ar' | 'pt'

export const SUPPORTED_LANGUAGES: { code: SupportedLanguage; name: string }[] = [
  { code: 'en', name: 'English' },
  { code: 'es', name: 'Español' },
  { code: 'fr', name: 'Français' },
  { code: 'ar', name: 'العربية' },
  { code: 'pt', name: 'Português' },
]

export interface Account {
  id: string
  name: string
  slug: string
  status: Status
  default_language: SupportedLanguage
  /** Account Manager: líder del proyecto. Recibe los informes de operación del agente. */
  email_account_manager: string | null
  /** Panelist Manager (nombre de columna histórico; lo leen los flujos de n8n del bot). */
  email_panelist_manager: string | null
  email_materials_supplier: string | null
  email_do_coordinator: string | null
  email_upu_account_manager: string | null
  email_allocation_plan_manager: string | null
  /** Calendario del informe de operación ("ONE operations report") que envía el agente a las 08:00 Madrid. */
  ops_report_frequency: OpsReportFrequency
  /** Semanal: días ISO (1 = lunes … 7 = domingo). */
  ops_report_weekdays: number[]
  /** Mensual: día del mes (1-31; en meses más cortos, el último día). */
  ops_report_month_day: number | null
  /** Correos extra que reciben el informe en copia, además de los roles estándar (minúsculas, máx. 20). */
  ops_report_extra_cc: string[]
  timezone: string
  created_at: string
  updated_at: string
}

/** Contactos por rol de la cuenta, para los mensajes automáticos de los agentes. */
export const ACCOUNT_CONTACT_FIELDS = [
  'email_account_manager',
  'email_panelist_manager',
  'email_materials_supplier',
  'email_do_coordinator',
  'email_upu_account_manager',
  'email_allocation_plan_manager',
] as const

export type AccountContactField = typeof ACCOUNT_CONTACT_FIELDS[number]

export type OpsReportFrequency = 'never' | 'weekly' | 'monthly'

export type AccountReportSchedule = {
  ops_report_frequency: OpsReportFrequency
  ops_report_weekdays: number[]
  ops_report_month_day: number | null
  ops_report_extra_cc: string[]
}

export type AccountFormData = {
  name: string
  slug: string
  status?: 'active' | 'inactive'
  default_language: SupportedLanguage
} & Partial<Record<AccountContactField, string | null>> & AccountReportSchedule  // contactos: se guardan con account_contacts_set (pestaña Roles y accesos)

export interface Region {
  id: string
  account_id: string
  name: string
  code: string
  country_code?: string
  description?: string
  status: 'active' | 'inactive'
  created_at: string
  updated_at: string
}

export interface City {
  id: string
  account_id: string
  region_id: string
  name: string
  code: string
  classification?: 'A' | 'B' | 'C'  // Legacy field, use account_city_classification table instead
  population?: number
  latitude?: number
  longitude?: number
  status: 'active' | 'inactive'
  created_at: string
  updated_at: string
}

export interface Carrier {
  id: string
  account_id: string
  code: string
  name: string
  type?: string
  status: 'active' | 'inactive'
  /** Forma de captura (panelists | carrier_link | both); ver src/lib/carrierCapture.ts. */
  capture_method?: CaptureMethod
  /** Correo de avisos de Carrier Link (incidencias del transportista); solo con Carrier Link. */
  notification_email?: string | null
  created_at: string
  updated_at: string
}

export interface Product {
  id: string
  account_id: string
  carrier_id: string
  code: string
  description: string
  standard_delivery_hours: number
  time_unit: 'hours' | 'days'
  status: 'active' | 'inactive'
  created_at: string
  updated_at: string
}

export interface MaterialCatalog {
  id: string
  account_id: string
  code: string
  name: string
  unit_measure?: string
  min_stock?: number
  description?: string
  status: 'active' | 'inactive'
  is_blocking: boolean
  created_at: string
  updated_at: string
}

export interface ProductMaterial {
  id: string
  account_id: string
  product_id: string
  material_id: string
  quantity: number
  created_at: string
  updated_at: string
  material_catalog?: MaterialCatalog
}

export interface DeliveryStandard {
  id: string
  account_id: string
  carrier_id: string
  product_id: string
  origin_city_id: string
  destination_city_id: string
  standard_time: number | null
  success_percentage: number | null
  time_unit: 'hours' | 'days'
  cl_first_mile_time: number
  cl_last_mile_time: number
  warning_threshold?: number | null
  critical_threshold?: number | null
  threshold_type?: 'relative' | 'absolute'
  created_at: string
  updated_at: string
}

export interface DeliveryStandardWithDetails extends DeliveryStandard {
  carrier?: Carrier
  product?: Product
  origin_city?: City
  destination_city?: City
}

// Allocation Plans
export interface GeneratedAllocationPlan {
  id: string
  account_id: string
  plan_name: string
  carrier_id: string
  product_id: string
  total_samples: number
  start_date: string
  end_date: string
  status: 'draft' | 'pending' | 'applied'
  created_at: string
  updated_at: string
  created_by?: string
}

export interface GeneratedAllocationPlanDetail {
  id: string
  account_id: string
  plan_id: string
  origin_node_id: string
  destination_node_id: string
  fecha_programada: string
  week_number: number
  month: number
  year: number
  status: 'pending' | 'notified' | 'sent' | 'received' | 'cancelled' | 'invalid' | 'transfer_error';
  idtag?: string
  generation_source?: 'plan' | 'pobox'
  created_at: string
  updated_at: string
}

export interface AllocationPlan {
  id: string
  account_id: string
  plan_name: string
  carrier_id: string
  product_id: string
  total_samples: number
  start_date: string
  end_date: string
  status: 'active' | 'completed' | 'archived'
  applied_date: string
  created_at: string
  updated_at: string
  created_by?: string
  applied_by?: string
}

export interface AllocationPlanDetail {
  id: string
  account_id: string
  plan_id: string
  origin_node_id: string
  destination_node_id: string
  fecha_programada: string
  week_number: number
  month: number
  year: number
  status: 'pending' | 'notified' | 'sent' | 'received' | 'cancelled' | 'invalid' | 'transfer_error' | 'deferred'
  // Tag and panelist fields
  tag_id?: string
  origin_panelist_id?: string
  destination_panelist_id?: string
  origin_panelist_name?: string
  destination_panelist_name?: string
  // Operation timestamps
  assigned_at?: string
  sent_at?: string
  delivered_at?: string
  received_at?: string;
  // Validation and transfer fields
  validation_errors?: string[] | null;
  transferred_to_one_db_at?: string | null;
  transfer_error_message?: string | null;
  // Reassignment fields
  original_origin_node_id?: string
  original_destination_node_id?: string
  reassignment_reason?: 'panelist_unavailable' | 'manual' | 'rebalancing'
  reassigned_at?: string
  reassigned_by?: string
  created_at: string
  updated_at: string
}

export interface GeneratedAllocationPlanWithDetails extends GeneratedAllocationPlan {
  carrier?: Carrier
  product?: Product
  details_count?: number
}

export interface AllocationPlanWithDetails extends AllocationPlan {
  carrier?: Carrier
  product?: Product
  details_count?: number
}

export interface AllocationPlanDetailWithRelations extends AllocationPlanDetail {
  plan?: AllocationPlan
  origin_node?: Node
  destination_node?: Node
  origin_city?: City
  destination_city?: City
  carrier?: Carrier
  product?: Product
  origin_panelist?: Panelist
  destination_panelist?: Panelist
  // Availability status fields from view
  origin_city_id?: string
  origin_city_name?: string
  origin_panelist_status?: string
  origin_availability_status?: 'unassigned' | 'unavailable' | 'available' | 'inactive'
  origin_unavailability_reason?: string
  destination_city_id?: string
  destination_city_name?: string
  destination_panelist_status?: string
  destination_availability_status?: 'unassigned' | 'unavailable' | 'available' | 'inactive'
  destination_unavailability_reason?: string
}

export interface Node {
  id: string
  account_id: string
  city_id: string
  auto_id: string
  status: 'active' | 'inactive'
  created_at: string
  updated_at: string
}

export interface Panelist {
  id: string
  account_id: string
  panelist_code: string
  name: string
  email: string
  mobile: string
  telegram_id?: string
  address_line1?: string
  address_line2?: string
  postal_code?: string
  address_city?: string
  address_country?: string
  /** Panelist's residence city, referencing the account's city catalog (cities.id).
   *  `address_city` is kept as optional free-text detail (locality/neighbourhood). */
  city_id?: string | null
  node_id: string
  language: SupportedLanguage
  status: 'active' | 'inactive' | 'unavailable_temp'
  created_at: string
  updated_at: string
  created_by?: string
  updated_by?: string
}

export interface PanelistUnavailability {
  id: string
  account_id: string
  panelist_id: string
  start_date: string
  end_date: string
  reason: 'vacation' | 'sick_leave' | 'personal' | 'training' | 'other'
  notes?: string
  status: 'active' | 'cancelled'
  created_at: string
  updated_at: string
  created_by?: string
  updated_by?: string
}

export interface PanelistWithNode extends Panelist {
  node?: Node
  city?: City
  region?: Region
}

export interface PanelistUnavailabilityWithPanelist extends PanelistUnavailability {
  panelist?: Panelist
}

export type PanelistAvailabilityStatus = 'available' | 'unavailable' | 'inactive' | 'no_panelist'

export interface NodeWithPanelist extends Node {
  panelist?: Panelist
  panelist_availability?: PanelistAvailabilityStatus
}

export interface Profile {
  id: string
  email: string
  full_name: string | null
  role: Role
  account_id: string | null
  status: Status
  preferred_language?: string
  created_at: string
  updated_at: string
}

export interface ProfileWithAccount extends Profile {
  account?: Account
}

export type Database = {
  public: {
    Tables: {
      accounts: {
        Row: Account
        Insert: {
          name: string
          slug: string
          status?: Status
        }
        Update: {
          name?: string
          slug?: string
          status?: Status
        }
      }
      profiles: {
        Row: Profile
        Insert: {
          id: string
          email: string
          full_name?: string | null
          role: Role
          account_id?: string | null
          status?: Status
        }
        Update: {
          email?: string
          full_name?: string | null
          role?: Role
          account_id?: string | null
          status?: Status
        }
      }
    }
  }
}

export type ProposalAction = 'reroute' | 'shift_date' | 'cancel' | 'none'
export type IncidentStatus = 'new' | 'auto_resolved' | 'pending_manager' | 'resolved'
export type ProposalStatus = 'pending' | 'auto_resolved' | 'manager_resolved' | 'info' | 'dismissed'
export type AffectedRole = 'origin' | 'destination'

export interface ReassignmentProposal {
  id: string
  account_id: string
  unavailability_id: string
  allocation_plan_detail_id: string
  affected_role: AffectedRole
  sample_status_at_detection: string | null
  suggested_action: ProposalAction
  suggested_target_node_id: string | null
  suggested_date: string | null
  suggested_reason: string | null
  final_action: string | null
  final_target_node_id: string | null
  final_date: string | null
  status: ProposalStatus
  confirmed_by: string | null
  confirmed_at: string | null
  resolution_note: string | null
  applied_at: string | null
  created_at: string
  updated_at: string
  // joins (opcionales, poblados por el hook)
  detail?: {
    id: string
    fecha_programada: string
    original_fecha_programada: string | null
    status: string
    origin_node_id: string
    destination_node_id: string
    // nodos antes del primer cambio de nodo (null si nunca cambio)
    original_origin_node_id?: string | null
    original_destination_node_id?: string | null
    origin_node?: { auto_id: string } | null
    destination_node?: { auto_id: string } | null
    plan?: SamplePlanInfo | null
  } | null
  suggested_target_node?: { id: string; auto_id: string } | null
  final_target_node?: { id: string; auto_id: string } | null
}

export interface IncidentInboxRow {
  unavailability_id: string
  panelist_name: string
  panelist_code: string
  node_label: string
  city_name: string
  start_date: string
  end_date: string
  reason: string | null
  incident_status: IncidentStatus
  auto_summary: string | null
  created_at: string
  affected_count: number
  origin_count: number
  destination_count: number
}

export interface UnavailabilityHeader {
  unavailability_id: string
  account_id: string | null
  panelist_id: string | null
  panelist_name: string
  panelist_code: string
  panelist_language: string | null
  start_date: string
  end_date: string
  reason: string | null
  node_id: string | null
  node_code: string | null
  city_id: string | null
  city_name: string | null
  incident_status: IncidentStatus
  auto_summary: string | null
  final_resolution: string | null
  resolved_at: string | null
}

// Carrier y producto del plan de una muestra (allocation_plans -> carriers / products).
export interface SamplePlanInfo {
  carrier?: { name: string | null } | null
  product?: { code: string | null; description: string | null } | null
}

// Motivos de found:false de suggest_for_cell / suggest_for_sample_move.
export type MoveReason =
  | 'not_found' | 'not_pending' | 'sample_not_movable' | 'other_city' | 'other_end' | 'no_day'
  | 'not_in_cell' | 'has_incident_line' | 'inactive_node'

// Respuesta de suggest_for_cell / suggest_for_sample_move (side solo en la segunda).
export interface MoveSuggestion {
  found: boolean
  reason?: MoveReason | string
  date?: string
  node_id?: string
  node_code?: string
  load_after?: number
  saturation_level?: 'normal' | 'high' | 'saturated'
  same_node?: boolean
  side?: 'origin' | 'destination'
}

// Muestra (allocation_plan_details) de una casilla nodo x semana del balance de la ciudad.
export interface CellSample {
  id: string
  fecha_programada: string
  status: string
  origin_node_id: string
  destination_node_id: string
  origin_node?: { auto_id: string } | null
  destination_node?: { auto_id: string } | null
  plan?: SamplePlanInfo | null
  lines?: { id: string; unavailability_id: string; status: string; affected_role: string }[] | null
}

// Baja activa de un panelista, ya mapeada a su nodo (panelists.node_id).
export interface NodeUnavailability {
  id: string
  panelist_id: string
  node_id: string
  start_date: string
  end_date: string
}

// Lo que se arrastra a una casilla: una linea pendiente de esta incidencia o una muestra.
export interface MoveDragPayload {
  kind: 'line' | 'sample'
  lineId?: string
  detailId: string
  fromNodeId: string
  otherEndNodeId: string
  fecha: string
  label: string
  plan?: SamplePlanInfo | null
}

// 'open' (new + pending_manager) ya no se ofrece en la bandeja; se conserva en el tipo.
export type IncidentStatusFilter = 'open' | 'all' | IncidentStatus // open = new + pending_manager

export interface CityLoadWeek {
  week_number: number
  week_start_date: string
  week_end_date: string
}

export interface CityNodeLoadRow {
  node_id: string
  node_code: string
  saturation_level: 'normal' | 'high' | 'saturated'
  counts: Record<string, { sent: number; received: number }> // week_start_date (lunes) -> {sent, received}
  total: { sent: number; received: number }
}

export type ReportedIncidentCategory =
  | 'missing_materials' | 'unreadable_label_receipt' | 'parcel_damaged' | 'parcel_returned'
  | 'how_to_send' | 'unavailability_request' | 'tag_photo_problem' | 'contact_data_change' | 'gps_location' | 'other'

export type ReportedIncidentStatus = 'open' | 'in_progress' | 'resolved' | 'dismissed' | 'auto_resolved'

export interface ReportedIncident {
  id: string
  account_id: string
  panelist_id: string
  category: ReportedIncidentCategory
  status: ReportedIncidentStatus
  description: string | null
  photo_url: string | null
  allocation_plan_detail_id: string | null
  linked_unavailability_id: string | null
  payload: Record<string, any> | null
  resolution_note: string | null
  reply_to_panelist: string | null
  reply_status: 'none' | 'pending_send' | 'sent'
  reported_at: string
  manager_seen_at?: string | null
  // joins para la bandeja
  panelist_name?: string
  panelist_code?: string
}

export interface ReportedIncidentDetail extends ReportedIncident {
  panelist: {
    id: string; name: string; panelist_code: string; email: string | null; mobile: string | null
    telegram_id: string | null; language: string | null; address_city: string | null; node_id: string | null
  } | null
  detail: {
    id: string; fecha_programada: string | null; status: string; tag_id: string | null
    origin_node_id: string | null; destination_node_id: string | null
    origin_panelist_id: string | null; destination_panelist_id: string | null
    origin_node: { auto_id: string } | null; destination_node: { auto_id: string } | null
    plan: { carrier: { name: string } | null; product: { description: string } | null } | null
  } | null
}

// ---- Errores de recepcion (RPCs rpc_receipt_* / rpc_broadcast_*) ----
export type ReceiptCaseStatus = 'fixed' | 'compensated' | 'informative' | 'pending' | 'needs_decision' | 'discarded'

export interface ReceiptDaySummary {
  attempts: number
  ok_first_time: number
  fixed: number
  compensated: number
  pending: number
  needs_decision: number
  informative: number
  by_reason: Record<string, number>
}

export interface ReceiptTrendPoint {
  day: string
  ok_first_time: number
  fixed: number
  compensated: number
  open: number
}

export interface ReceiptRepeatPanelist {
  panelist_id: string
  name: string
  panelist_code: string
  language: string | null
  fails_7d: number
  fails_30d: number
  top_reason: string | null
  last_notice_at: string | null
}

export interface ReceiptCase {
  id: string
  panelist_name: string | null
  tag_raw: string
  tag_norm: string | null
  reason: string
  status: ReceiptCaseStatus
  attempts: number
  first_attempt_at: string
  detail_id: string | null
  culprit_name: string | null
  culprit_role: 'sender' | 'receiver' | null
  resolved_by_name: string | null
  resolved_at: string | null
}

export interface ReceiptCandidateShipment {
  id: string
  tag_id: string | null
  fecha_programada: string
  origin_panelist_name: string | null
}

export interface BroadcastRecipientsByLang { language: string; n: number }

export interface BroadcastHistoryRow {
  broadcast_id: string
  created_at: string
  body_en: string | null
  total: number
  sent: number
  failed: number
}
