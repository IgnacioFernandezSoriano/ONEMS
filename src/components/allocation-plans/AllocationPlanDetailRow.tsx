import React, { useState } from 'react'
import type { AllocationPlanDetailWithRelations } from '@/lib/types'
import { RegisterShipmentModal } from './RegisterShipmentModal'
import { RegisterReceptionModal } from './RegisterReceptionModal'
import { getISOWeekFromDate } from '@/utils/weekUtils'

import { useTranslation } from '@/hooks/useTranslation';
import { ensureCurrent } from '@/lib/activeMasters';
interface Props {
  detail: AllocationPlanDetailWithRelations
  nodes: any[]
  panelists: any[]
  selected: boolean
  showIdColumn?: boolean
  onToggleSelect: () => void
  onUpdate: (id: string, updates: any) => Promise<void>
  onMarkAsSent: (id: string, data: any) => Promise<void>
  onEdit: (detail: AllocationPlanDetailWithRelations) => void
  getNodesByCity: (cityId: string) => any[]
  readOnly?: boolean
}

export function AllocationPlanDetailRow({
  detail,
  nodes,
  panelists,
  selected,
  showIdColumn = false,
  onToggleSelect,
  onUpdate,
  onMarkAsSent,
  onEdit,
  getNodesByCity,
  readOnly = false,
}: Props) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [showShipmentModal, setShowShipmentModal] = useState(false)
  const [showReceptionModal, setShowReceptionModal] = useState(false)

  // Determine if record is editable
  const isCompleted = detail.status === 'received'
  // 'deferred' = fila sintetica del registro por compensar: solo lectura (sin editar, enviar ni recibir); se puede
  // seleccionar para borrarla en bloque
  const isDeferred = detail.status === 'deferred'
  const isNonEditable = isDeferred || ['sent', 'received', 'cancelled', 'invalid'].includes(detail.status) || isCompleted
  const canEdit = !isNonEditable && !readOnly

  // Solo nodos activos; el nodo ya asignado se mantiene visible (marcado) aunque esté inactivo
  const originOpts = ensureCurrent(detail.origin_city_id ? getNodesByCity(detail.origin_city_id) : [], detail.origin_node)
  const destinationOpts = ensureCurrent(detail.destination_city_id ? getNodesByCity(detail.destination_city_id) : [], detail.destination_node)
  const originNodes = originOpts.options
  const destinationNodes = destinationOpts.options
  
  // Lookup panelists by node_id if names are not populated in the database
  const originPanelist = panelists.find(p => p.node_id === detail.origin_node_id)
  const destinationPanelist = panelists.find(p => p.node_id === detail.destination_node_id)
  
  const originPanelistName = detail.origin_panelist_name || originPanelist?.name || ''
  const destinationPanelistName = detail.destination_panelist_name || destinationPanelist?.name || ''

  const handleUpdate = async (field: string, value: any) => {
    try {
      setSaving(true)
      
      // If updating fecha_programada, calculate week_number and year automatically
      if (field === 'fecha_programada') {
        const { year, week_number } = getISOWeekFromDate(value)
        await onUpdate(detail.id, { 
          [field]: value,
          year,
          week_number
        })
      } else {
        await onUpdate(detail.id, { [field]: value })
      }
      
      setEditing(null)
    } catch (error: any) {
      alert(t('hc.allocation_plan_detail_row.error', { message: error.message }))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
    <tr className={`${selected ? 'bg-blue-50' : ''} hover:bg-gray-50`}>
      {/* Checkbox */}
      <td className="px-4 py-3">
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggleSelect}
          className="rounded border-gray-300"
        />
      </td>

      {/* Event ID */}
      {showIdColumn && (
        <td className="px-4 py-3 text-xs text-gray-600 font-mono whitespace-nowrap">
          {detail.id}
        </td>
      )}

      {/* Plan */}
      <td className="px-4 py-3 text-sm">{detail.plan?.plan_name}</td>

      {/* Carrier */}
      <td className="px-4 py-3 text-sm">{detail.carrier?.name}</td>

      {/* Product */}
      <td className="px-4 py-3 text-sm">{detail.product?.description}</td>

      {/* Origin City */}
      <td className="px-4 py-3 text-sm font-medium">{detail.origin_city?.name}</td>

      {/* Origin Node - Editable */}
      <td className="px-4 py-3 text-sm">
        {editing === 'origin_node' && canEdit ? (
          <select
            value={detail.origin_node_id}
            onChange={(e) => handleUpdate('origin_node_id', e.target.value)}
            onBlur={() => setEditing(null)}
            autoFocus
            className="w-full border rounded px-2 py-1 text-sm"
            disabled={saving}
          >
            {originNodes.map((node) => (
              <option key={node.id} value={node.id}>
                {node.auto_id}{node.id === originOpts.inactiveId ? ` (${t('common.inactive')})` : ''}
              </option>
            ))}
          </select>
        ) : (
          <button
            onClick={() => canEdit && setEditing('origin_node')}
            className={`text-left w-full ${canEdit ? 'hover:text-blue-600 cursor-pointer' : 'cursor-not-allowed text-gray-500'}`}
            disabled={!canEdit}
          >
            {detail.origin_node?.auto_id}
          </button>
        )}
      </td>

      {/* Destination City */}
      <td className="px-4 py-3 text-sm font-medium">{detail.destination_city?.name}</td>

      {/* Destination Node - Editable */}
      <td className="px-4 py-3 text-sm">
        {editing === 'destination_node' && canEdit ? (
          <select
            value={detail.destination_node_id}
            onChange={(e) => handleUpdate('destination_node_id', e.target.value)}
            onBlur={() => setEditing(null)}
            autoFocus
            className="w-full border rounded px-2 py-1 text-sm"
            disabled={saving}
          >
            {destinationNodes.map((node) => (
              <option key={node.id} value={node.id}>
                {node.auto_id}{node.id === destinationOpts.inactiveId ? ` (${t('common.inactive')})` : ''}
              </option>
            ))}
          </select>
        ) : (
          <button
            onClick={() => canEdit && setEditing('destination_node')}
            className={`text-left w-full ${canEdit ? 'hover:text-blue-600 cursor-pointer' : 'cursor-not-allowed text-gray-500'}`}
            disabled={!canEdit}
          >
            {detail.destination_node?.auto_id}
          </button>
        )}
      </td>

      {/* Scheduled Date - Editable */}
      <td className="px-4 py-3 text-sm">
        {editing === 'fecha_programada' && canEdit ? (
          <input
            type="date"
            value={detail.fecha_programada}
            onChange={(e) => handleUpdate('fecha_programada', e.target.value)}
            onBlur={() => setEditing(null)}
            autoFocus
            className="w-full border rounded px-2 py-1 text-sm"
            disabled={saving}
          />
        ) : (
          <button
            onClick={() => canEdit && setEditing('fecha_programada')}
            className={`text-left w-full ${canEdit ? 'hover:text-blue-600 cursor-pointer' : 'cursor-not-allowed text-gray-500'}`}
            disabled={!canEdit}
          >
            {detail.fecha_programada}
          </button>
        )}
      </td>

      {/* Week */}
      <td className="px-4 py-3 text-sm text-gray-600">
        {detail.year}-W{String(detail.week_number).padStart(2, '0')}
      </td>

      {/* Tag ID - Editable */}
      <td className="px-4 py-3 text-sm">
        {editing === 'tag_id' && canEdit ? (
          <input
            type="text"
            value={detail.tag_id || ''}
            onChange={(e) => handleUpdate('tag_id', e.target.value)}
            onBlur={() => setEditing(null)}
            autoFocus
            className="w-full border rounded px-2 py-1 text-sm"
            disabled={saving}
            placeholder={t('hc.allocation_plan_detail_row.tag_id_placeholder')}
          />
        ) : (
          <button
            onClick={() => canEdit && setEditing('tag_id')}
            className={`text-left w-full ${canEdit ? 'hover:text-blue-600 cursor-pointer' : 'cursor-not-allowed text-gray-500'}`}
            disabled={!canEdit}
          >
            {detail.tag_id || <span className="text-gray-400">-</span>}
          </button>
        )}
      </td>

      {/* Origin Panelist */}
      <td className="px-4 py-3 text-sm text-gray-600">
        {originPanelistName}
      </td>

      {/* Origin Availability Status */}
      <td className="px-4 py-3">
        {detail.origin_availability_status === 'unavailable' ? (
          <div className="flex flex-col gap-1">
            <span className="px-2 py-1 rounded text-xs bg-red-100 text-red-800 font-semibold">
              ⚠ {t('hc.allocation_plan_detail_row.unavailable')}
            </span>
            {detail.origin_unavailability_reason && (
              <span className="text-xs text-gray-500">
                {detail.origin_unavailability_reason}
              </span>
            )}
          </div>
        ) : detail.origin_availability_status === 'unassigned' ? (
          <span className="px-2 py-1 rounded text-xs bg-gray-100 text-gray-600">
            {t('hc.allocation_plan_detail_row.no_panelist')}
          </span>
        ) : detail.origin_availability_status === 'inactive' ? (
          <span className="px-2 py-1 rounded text-xs bg-gray-300 text-gray-700">
            {t('hc.allocation_plan_detail_row.inactive')}
          </span>
        ) : (
          <span className="px-2 py-1 rounded text-xs bg-green-100 text-green-800">
            ✓ {t('hc.allocation_plan_detail_row.available')}
          </span>
        )}
      </td>

      {/* Destination Panelist */}
      <td className="px-4 py-3 text-sm text-gray-600">
        {destinationPanelistName}
      </td>

      {/* Destination Availability Status */}
      <td className="px-4 py-3">
        {detail.destination_availability_status === 'unavailable' ? (
          <div className="flex flex-col gap-1">
            <span className="px-2 py-1 rounded text-xs bg-red-100 text-red-800 font-semibold">
              ⚠ {t('hc.allocation_plan_detail_row.unavailable')}
            </span>
            {detail.destination_unavailability_reason && (
              <span className="text-xs text-gray-500">
                {detail.destination_unavailability_reason}
              </span>
            )}
          </div>
        ) : detail.destination_availability_status === 'unassigned' ? (
          <span className="px-2 py-1 rounded text-xs bg-gray-100 text-gray-600">
            {t('hc.allocation_plan_detail_row.no_panelist')}
          </span>
        ) : detail.destination_availability_status === 'inactive' ? (
          <span className="px-2 py-1 rounded text-xs bg-gray-300 text-gray-700">
            {t('hc.allocation_plan_detail_row.inactive')}
          </span>
        ) : (
          <span className="px-2 py-1 rounded text-xs bg-green-100 text-green-800">
            ✓ {t('hc.allocation_plan_detail_row.available')}
          </span>
        )}
      </td>

      {/* Status */}
      <td className="px-4 py-3">
        {detail.status === 'invalid' && detail.validation_errors ? (
          <div className="group relative inline-block">
            <span className="px-2 py-1 rounded text-xs font-medium bg-red-100 text-red-800 border border-red-300 cursor-help">
              ⚠ {t('hc.allocation_plan_detail_row.invalid')}
            </span>
            <div className="absolute z-50 invisible group-hover:visible bg-gray-900 text-white text-xs rounded py-2 px-3 bottom-full left-0 mb-2 w-64 shadow-lg">
              <div className="font-semibold mb-1">{t('hc.allocation_plan_detail_row.validation_errors')}</div>
              <ul className="list-disc list-inside space-y-1">
                {detail.validation_errors.map((error, idx) => (
                  <li key={idx}>{error}</li>
                ))}
              </ul>
              <div className="absolute top-full left-4 -mt-1 border-4 border-transparent border-t-gray-900"></div>
            </div>
          </div>
        ) : detail.status === 'transfer_error' ? (
          <div className="group relative inline-block">
            <span className="px-2 py-1 rounded text-xs font-medium bg-orange-100 text-orange-800 border border-orange-300 cursor-help">
              ⚠ {t('hc.allocation_plan_detail_row.transfer_error')}
            </span>
            {detail.transfer_error_message && (
              <div className="absolute z-50 invisible group-hover:visible bg-gray-900 text-white text-xs rounded py-2 px-3 bottom-full left-0 mb-2 w-64 shadow-lg">
                <div className="font-semibold mb-1">{t('hc.allocation_plan_detail_row.error_label')}</div>
                <div>{detail.transfer_error_message}</div>
                <div className="absolute top-full left-4 -mt-1 border-4 border-transparent border-t-gray-900"></div>
              </div>
            )}
          </div>
        ) : isDeferred ? (
          <span
            className="px-2 py-1 rounded text-xs font-medium bg-amber-50 text-amber-800 border border-dashed border-amber-400 cursor-help"
            title={t('allocation_plans.status_deferred_help')}
          >
            {t('allocation_plans.status_deferred')}
          </span>
        ) : (
          <span
            className={`px-2 py-1 rounded text-xs font-medium ${
              detail.status === 'received'
                ? 'bg-green-100 text-green-800'
                : detail.status === 'sent'
                ? 'bg-blue-100 text-blue-800'
                : detail.status === 'notified'
                ? 'bg-cyan-100 text-cyan-800'
                : detail.status === 'cancelled'
                ? 'bg-red-100 text-red-800'
                : 'bg-yellow-100 text-yellow-800' // pending
            }`}
          >
            {t(`allocation_plans.${detail.status}`, undefined, detail.status)}
          </span>
        )}
      </td>

      {/* Actions */}
      <td className="px-4 py-3">
        <div className="flex gap-2 items-center">
          {canEdit && (
            <button
              onClick={() => onEdit(detail)}
              className="p-1 text-gray-600 hover:text-blue-600 hover:bg-blue-50 rounded transition-colors"
              title={t('allocation_plans.edit_record')}
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
              </svg>
            </button>
          )}
          
          {!readOnly && (detail.status === 'pending' || detail.status === 'notified') ? (
            <button
              onClick={() => setShowShipmentModal(true)}
              className="px-3 py-1 bg-blue-600 text-white rounded text-xs hover:bg-blue-700"
              title={t('allocation_plans.register_shipment')}
            >
              {t('allocation_plans.send')}
            </button>
          ) : null}
          
          {!readOnly && detail.status === 'sent' ? (
            <button
              onClick={() => setShowReceptionModal(true)}
              className="px-3 py-1 bg-green-600 text-white rounded text-xs hover:bg-green-700"
              title={t('allocation_plans.register_reception')}
            >
              {t('allocation_plans.receive')}
            </button>
          ) : null}
          
          {detail.status === 'received' ? (
            <span className="text-xs text-gray-500">{t('allocation_plans.completed')}</span>
          ) : null}
          
          {detail.status === 'cancelled' ? (
            <span className="text-xs text-gray-500">{t('stock.cancelled')}</span>
          ) : null}
        </div>
      </td>
    </tr>
    
    {/* Modals */}
    {showShipmentModal && (
      <RegisterShipmentModal
        detail={detail}
        panelists={panelists}
        onClose={() => setShowShipmentModal(false)}
        onRegister={async (data) => {
          await onMarkAsSent(detail.id, data)
          setShowShipmentModal(false)
        }}
      />
    )}
    
    {showReceptionModal && (
      <RegisterReceptionModal
        detail={detail}
        panelists={panelists}
        onClose={() => setShowReceptionModal(false)}
        onRegister={async (data) => {
          await onUpdate(detail.id, {
            ...data,
            status: 'received',
          })
          setShowReceptionModal(false)
        }}
      />
    )}
  </>
  )
}
