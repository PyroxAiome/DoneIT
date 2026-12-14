import { useState } from 'react';
import { api } from '../lib/api';
import {
  Building2, MapPin, User, MoreVertical, Edit3, Trash2, Tag, Star, Clock, ShieldAlert, CheckCircle2
} from 'lucide-react';

const PRIORITY_STYLES = {
  active: 'border-l-4 border-l-emerald-500',
  highly_active: 'border-l-4 border-l-amber-500',
  regular: 'border-l-4 border-l-blue-500',
  dormant: 'border-l-4 border-l-slate-400',
  lost: 'border-l-4 border-l-red-600 bg-red-50/20',
  low: 'border-l-4 border-l-slate-400',
  medium: 'border-l-4 border-l-emerald-500',
  high: 'border-l-4 border-l-amber-500',
  critical: 'border-l-4 border-l-red-600'
};

const PRIORITY_BADGES = {
  active: { label: '🟢 Active', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  highly_active: { label: '⚡ Highly Active', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  regular: { label: '🔷 Regular', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
  dormant: { label: '🌙 Dormant', cls: 'bg-gray-100 text-gray-600 border-gray-200' },
  lost: { label: '❌ Lost', cls: 'bg-red-100 text-red-700 border-red-200' }
};

const STAGE_LABELS = {
  suspect: 'Suspect',
  prospect: 'Prospect',
  presentation: 'Presentation',
  demo: 'Demo',
  spec_tender: 'Spec of Tender',
  enquiry: 'Enquiry',
  quotation: 'Quotation',
  design_optimisation: 'Design Optimisation',
  negotiation: 'Negotiation',
  pending_order_receipts: 'Pending Order Receipts',
  design_negotiation: 'Design Negotiation',
  dfp: 'DFP',
  order: 'Order',
  billing: 'Billing',

  proforma_invoice: 'Proforma Invoice',
  tax_invoice: 'Tax Invoice',
  billing_approved: 'Billing Approved',
  payment_pending: 'Payment Pending',

  payment_due: 'Payment Due',
  followup: 'Collection Followup',
  partially_collected: 'Partially Collected',
  fully_collected: 'Fully Collected'
};

export default function SalesLeadCard({ lead, onClick, onEdit, onDelete, onStageChange, userRole, canEditSales = true }) {
  const [showMenu, setShowMenu] = useState(false);
  const canEdit = canEditSales && ['admin', 'sales_manager', 'sales_executive'].includes(userRole);

  const formatCurrency = (val) => {
    if (!val || isNaN(val)) return '₹0';
    if (val >= 10000000) return `₹${(val / 10000000).toFixed(2)} Cr`;
    if (val >= 100000) return `₹${(val / 100000).toFixed(2)} Lakh`;
    return `₹${val.toLocaleString('en-IN')}`;
  };

  let skippedList = [];
  try {
    skippedList = typeof lead.skipped_stages === 'string'
      ? JSON.parse(lead.skipped_stages || '[]')
      : (lead.skipped_stages || []);
  } catch (e) {
    skippedList = [];
  }

  // Days in current stage calculation
  const getDaysInStage = () => {
    if (!lead.stage_updated_at) return 0;
    const diffTime = Math.abs(new Date() - new Date(lead.stage_updated_at));
    return Math.floor(diffTime / (1000 * 60 * 60 * 24));
  };
  const daysInStage = getDaysInStage();
  const priorityBadge = PRIORITY_BADGES[lead.priority];

  return (
    <div
      onClick={onClick}
      className={`card relative z-10 hover:z-50 p-3.5 bg-white rounded-xl border border-gray-200 hover:border-amber-400 hover:shadow-md transition-all cursor-pointer group ${PRIORITY_STYLES[lead.priority] || PRIORITY_STYLES.active}`}
    >
      {/* Top Header Row */}
      <div className="flex items-start justify-between gap-2 mb-2">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap mb-1">
            <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-gray-100 text-gray-700 border border-gray-200">
              {STAGE_LABELS[lead.current_stage] || lead.current_stage} ({lead.probability_pct || 0}%)
            </span>

            {priorityBadge && (
              <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${priorityBadge.cls}`}>
                {priorityBadge.label}
              </span>
            )}

            {lead.category === 'lakshya' && (
              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 flex items-center gap-0.5">
                <Tag className="w-2.5 h-2.5" />
                Lakshya
              </span>
            )}
          </div>

          <div>
            <h4 className="font-semibold text-gray-900 text-sm truncate group-hover:text-amber-700 transition-colors">
              {lead.title}
            </h4>

            {/* Hover Full-Text Popover (Pops UP in native app theme) */}
            <div className="absolute left-0 right-0 bottom-full mb-2.5 hidden group-hover:block z-50 pointer-events-none p-3 bg-white text-gray-900 rounded-xl shadow-xl border border-gray-200 text-left space-y-1.5 min-w-[240px] max-w-sm animate-in fade-in duration-150">
              <div className="font-bold text-xs text-gray-900 leading-snug">
                {lead.title}
              </div>
              {lead.description && (
                <p className="text-[11px] text-gray-600 leading-relaxed font-normal whitespace-normal">
                  {lead.description}
                </p>
              )}
              {(lead.client_company || lead.client_name) && (
                <div className="text-[10px] text-gray-500 pt-1 border-t border-gray-100">
                  Client: {lead.client_company || lead.client_name}
                </div>
              )}
              <div className="absolute -bottom-1.5 left-6 w-3 h-3 bg-white rotate-45 border-b border-r border-gray-200"></div>
            </div>
          </div>
        </div>

        {/* Options Menu (Only for sales team with write rights) */}
        {canEdit && (
          <div className="relative" onClick={(e) => e.stopPropagation()}>
            <button
              onClick={() => setShowMenu(!showMenu)}
              className="p-1 hover:bg-gray-100 rounded text-gray-400 hover:text-gray-600 transition-colors"
            >
              <MoreVertical className="w-4 h-4" />
            </button>

            {showMenu && (
              <div className="absolute right-0 top-6 w-40 bg-white rounded-xl shadow-lg border border-gray-100 py-1 z-20 animate-in fade-in">
                <button
                  onClick={() => { setShowMenu(false); if (onEdit) onEdit(lead); }}
                  className="w-full text-left px-3 py-1.5 text-xs text-gray-700 hover:bg-gray-50 flex items-center gap-2"
                >
                  <Edit3 className="w-3.5 h-3.5 text-gray-500" />
                  Edit Details
                </button>
                {['admin', 'sales_manager'].includes(userRole) && lead.category === 'general' && (
                  <button
                    onClick={async () => {
                      setShowMenu(false);
                      if (window.confirm(`Promote "${lead.title}" to Order Lakshya (Hot Prospect)?`)) {
                        try {
                          await api.updateSalesLead(lead.id, { category: 'lakshya' });
                          window.dispatchEvent(new CustomEvent('sales-updated'));
                        } catch (err) {
                          alert(err.message || 'Failed to update lead category');
                        }
                      }
                    }}
                    className="w-full text-left px-3 py-1.5 text-xs text-amber-800 hover:bg-amber-50 flex items-center gap-2 font-medium"
                  >
                    <Tag className="w-3.5 h-3.5 text-amber-600" />
                    Move to Order Lakshya
                  </button>
                )}
                {userRole === 'admin' && onDelete && (
                  <button
                    onClick={() => { setShowMenu(false); onDelete(lead); }}
                    className="w-full text-left px-3 py-1.5 text-xs text-red-600 hover:bg-red-50 flex items-center gap-2"
                  >
                    <Trash2 className="w-3.5 h-3.5 text-red-500" />
                    Delete Lead
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Value & Location Banner */}
      <div className="flex items-center justify-between gap-2 py-1.5 px-2 bg-gray-50 rounded-lg mb-2 text-xs">
        <div className="font-bold text-gray-900 flex items-center gap-1">
          {formatCurrency(lead.lead_value)}
        </div>
        {(lead.city || lead.region) && (
          <div className="text-[11px] text-gray-500 flex items-center gap-1 truncate">
            <MapPin className="w-3 h-3 text-gray-400 shrink-0" />
            <span className="truncate">{lead.city ? `${lead.city}, ` : ''}{lead.region ? lead.region.replace('_', ' ') : ''}</span>
          </div>
        )}
      </div>

      {/* Building Structure Nomenclature Badge */}
      {lead.building_nomenclature && (
        <div className="mb-2 px-2 py-1 bg-amber-50/80 border border-amber-200/90 rounded-md flex items-center gap-1.5 text-[11px] text-amber-950 font-mono font-bold truncate shadow-2xs">
          <span className="text-xs shrink-0">🏢</span>
          <span className="truncate" title={lead.building_nomenclature}>{lead.building_nomenclature}</span>
        </div>
      )}

      {/* Skipped Stage Warning Badge (RED) */}
      {skippedList.length > 0 && (
        <div className="mb-2 p-1.5 bg-red-50 border border-red-200 rounded-lg flex items-center gap-1.5 text-[11px] text-red-700 font-medium animate-in fade-in">
          <ShieldAlert className="w-3.5 h-3.5 text-red-600 shrink-0" />
          <span className="truncate">
            Skipped: {skippedList.map(s => STAGE_LABELS[s] || s).join(', ')}
          </span>
        </div>
      )}

      {/* Metadata Badges */}
      <div className="space-y-1 text-[11px] text-gray-600 mb-2">
        {(lead.client_company || lead.client_name) && (
          <div className="flex items-center gap-1 text-gray-700 font-medium truncate">
            <Building2 className="w-3 h-3 text-gray-500 shrink-0" />
            <span className="truncate">
              Client: {lead.client_company || lead.client_name} {lead.client_name && lead.client_company ? `(${lead.client_name})` : ''}
            </span>
          </div>
        )}

        {lead.consultant_name && (
          <div className="flex items-center gap-1 text-gray-500 truncate">
            <User className="w-3 h-3 text-gray-400 shrink-0" />
            <span className="truncate">Consultant: {lead.consultant_name}</span>
          </div>
        )}

        {lead.goal_name && (
          <div className="flex items-center gap-1 text-amber-800 font-medium truncate">
            <Tag className="w-3 h-3 text-amber-600 shrink-0" />
            <span className="truncate">Goal: {lead.goal_name}</span>
          </div>
        )}
      </div>

      {/* Action Button: Confirm Order (for Admin on pre-order leads) */}
      {canEdit && userRole === 'admin' && lead?.category !== 'billing_lakshya' && lead?.category !== 'collection_lakshya' && (
        <button
          onClick={async (e) => {
            e.stopPropagation();
            if (window.confirm(`Confirm order for "${lead.title}" and move to Billing Lakshya?`)) {
              try {
                await api.confirmSalesOrder(lead.id);
                window.dispatchEvent(new CustomEvent('sales-updated'));
              } catch (err) {
                alert(err.message || 'Failed to confirm order');
              }
            }
          }}
          className="w-full mb-2 py-1.5 px-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-lg shadow-xs flex items-center justify-center gap-1.5 transition-colors"
        >
          <CheckCircle2 className="w-3.5 h-3.5" />
          Confirm Order
        </button>
      )}

      {/* Action Button: Move to Collection (for Billing leads in payment_pending) */}
      {canEdit && lead.category === 'billing_lakshya' && lead.current_stage === 'payment_pending' && (
        <button
          onClick={async (e) => {
            e.stopPropagation();
            if (window.confirm(`Move lead "${lead.title}" to Collection Lakshya?`)) {
              try {
                await api.moveSalesLeadToCollection(lead.id);
                window.dispatchEvent(new CustomEvent('sales-updated'));
              } catch (err) {
                alert(err.message || 'Failed to move to collection');
              }
            }
          }}
          className="w-full mb-2 py-1.5 px-2 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-lg shadow-xs flex items-center justify-center gap-1.5 transition-colors"
        >
          <CheckCircle2 className="w-3.5 h-3.5" />
          Move to Collection
        </button>
      )}

      {/* Footer Info Row */}
      <div className="flex items-center justify-between pt-2 border-t border-gray-100 text-[11px] text-gray-500">
        <div className="flex items-center gap-1">
          <User className="w-3 h-3 text-gray-400" />
          <span className="truncate max-w-[100px]">{lead.assignee_name || 'Unassigned'}</span>
        </div>

        <div className="flex items-center gap-2">
          {parseInt(lead.leverage_contact_count || 0, 10) > 0 && (
            <span className="text-amber-600 font-medium flex items-center gap-0.5" title="Leverage champion contact present">
              <Star className="w-3 h-3 fill-amber-400 text-amber-500" />
            </span>
          )}

          <div className={`flex items-center gap-0.5 ${daysInStage > 30 ? 'text-amber-600 font-semibold' : 'text-gray-400'}`}>
            <Clock className="w-3 h-3" />
            <span>{daysInStage}d</span>
          </div>
        </div>
      </div>
    </div>
  );
}
