import { useState, useEffect, useRef, useCallback } from 'react';
import { api } from '../lib/api';
import SalesPipelineBoard from './SalesPipelineBoard';
import SalesLeadModal from './SalesLeadModal';
import SalesLeadDetailModal from './SalesLeadDetailModal';
import SalesGoalModal from './SalesGoalModal';
import SalesMonthlyReport from './SalesMonthlyReport';
import SalesTargetModal from './SalesTargetModal';
import SalesTargetDashboard from './SalesTargetDashboard';
import {
  TrendingUp, Target, Plus, Search, Filter, Briefcase,
  CheckCircle2, Award, Tag, Calendar, UserCheck, Edit2, Trash2,
  Clock, History, X, ChevronRight
} from 'lucide-react';

const STAGE_LABEL_MAP = {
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
  order: 'Order Confirmed',
  proforma_invoice: 'Proforma Invoice',
  tax_invoice: 'Tax Invoice',
  billing_approved: 'Billing Approved',
  payment_pending: 'Payment Pending',
  payment_due: 'Payment Due',
  followup: 'Collection Followup',
  partially_collected: 'Partially Collected',
  fully_collected: 'Fully Collected'
};

const UPDATE_EVENT_META = {
  stage_change: { label: 'Stage Move', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  daily_log: { label: 'Daily Log', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
  log_comment: { label: 'Log Comment', cls: 'bg-slate-100 text-slate-700 border-slate-200' },
  activity: { label: 'Activity', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  problem: { label: 'Issue Raised', cls: 'bg-red-50 text-red-700 border-red-200' },
  problem_reply: { label: 'Issue Reply', cls: 'bg-orange-50 text-orange-700 border-orange-200' },
  lead_created: { label: 'New Lead', cls: 'bg-gray-100 text-gray-700 border-gray-200' }
};

const formatUpdateTimeIST = (ts) => {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata'
  });
};

const STAGES = [
  { key: 'suspect', label: 'Suspect' },
  { key: 'prospect', label: 'Prospect' },
  { key: 'presentation', label: 'Presentation' },
  { key: 'demo', label: 'Demo' },
  { key: 'spec_tender', label: 'Spec of Tender' },
  { key: 'enquiry', label: 'Enquiry' },
  { key: 'quotation', label: 'Quotation' },
  { key: 'design_optimisation', label: 'Design Optimisation' },
  { key: 'negotiation', label: 'Negotiation' },
  { key: 'pending_order_receipts', label: 'Pending Order Receipts' }
];

const SOURCES = [
  { value: 'referral', label: 'Referral' },
  { value: 'cold_call', label: 'Cold Call' },
  { value: 'website', label: 'Website' },
  { value: 'exhibition', label: 'Exhibition' },
  { value: 'tender_portal', label: 'Tender Portal' },
  { value: 'consultant', label: 'Consultant' },
  { value: 'existing_client', label: 'Existing Client' },
  { value: 'other', label: 'Other' }
];

const REGIONS = [
  { value: 'north_india', label: 'North India' },
  { value: 'south_india', label: 'South India' },
  { value: 'west_india', label: 'West India' },
  { value: 'east_india', label: 'East India' },
  { value: 'central_india', label: 'Central India' },
  { value: 'international', label: 'International' }
];

export default function SalesDashboard({ user, initialAssigneeId = '', initialLeadId = null, onClearLeadId = null }) {
  // Main view tabs: 'board' | 'report' | 'targets'
  const [activeTab, setActiveTab] = useState('board');

  // Sub-filter: 'general' | 'order_lakshya' | 'billing_lakshya' | 'collection_lakshya'
  const [subCategory, setSubCategory] = useState('general');
  const [selectedGoalId, setSelectedGoalId] = useState(null);

  // Data states
  const [leads, setLeads] = useState([]);
  const [goals, setGoals] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [loading, setLoading] = useState(true);

  // Filter states
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 220);
    return () => clearTimeout(t);
  }, [search]);
  const [stageFilter, setStageFilter] = useState('');
  const [productFilter, setProductFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [regionFilter, setRegionFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [assigneeFilter, setAssigneeFilter] = useState(initialAssigneeId ? String(initialAssigneeId) : '');

  // Updates / "Who changed what" filter states
  const [updateDateFilter, setUpdateDateFilter] = useState('all');
  const [updateStartDate, setUpdateStartDate] = useState('');
  const [updateEndDate, setUpdateEndDate] = useState('');
  const [updatedByFilter, setUpdatedByFilter] = useState('');
  const [showUpdatesFeed, setShowUpdatesFeed] = useState(false);
  const [updatesList, setUpdatesList] = useState([]);
  const [updatesLoading, setUpdatesLoading] = useState(false);
  const [hasLoadedUpdates, setHasLoadedUpdates] = useState(false);
  const [updatesRefreshKey, setUpdatesRefreshKey] = useState(0);
  const [isFilteringLeads, setIsFilteringLeads] = useState(false);
  const leadsSeqRef = useRef(0);
  const updatesSeqRef = useRef(0);

  // Modals
  const [showLeadModal, setShowLeadModal] = useState(false);
  const [editingLead, setEditingLead] = useState(null);
  const [showGoalModal, setShowGoalModal] = useState(false);
  const [editingGoal, setEditingGoal] = useState(null);
  const [showTargetModal, setShowTargetModal] = useState(false);
  const [selectedLeadId, setSelectedLeadId] = useState(null);
  const [selectedLeadFocus, setSelectedLeadFocus] = useState(null);

  const openLeadWithFocus = (ev) => {
    const rawFallbackId = ev.event_id ? String(ev.event_id).split('-').pop() : null;
    const targetId = ev.target_id || (rawFallbackId ? Number(rawFallbackId) : null);
    let focus = { tab: 'pipeline', itemType: 'lead', itemId: ev.lead_id, seq: Date.now() };
    if (ev.event_type === 'problem' || ev.event_type === 'problem_reply') {
      focus = { tab: 'strategy_problems', itemType: 'prob', itemId: targetId, seq: Date.now() };
    } else if (ev.event_type === 'activity') {
      focus = { tab: 'timeline', itemType: 'act', itemId: targetId, seq: Date.now() };
    } else if (ev.event_type === 'stage_change') {
      focus = { tab: 'pipeline', itemType: 'stage', itemId: targetId, seq: Date.now() };
    } else if (ev.event_type === 'daily_log' || ev.event_type === 'log_comment') {
      focus = { tab: 'pipeline', itemType: 'log', itemId: targetId, seq: Date.now() };
    }
    setSelectedLeadFocus(focus);
    setSelectedLeadId(ev.lead_id);
  };

  useEffect(() => {
    if (initialAssigneeId !== undefined && initialAssigneeId !== null) {
      setAssigneeFilter(initialAssigneeId ? String(initialAssigneeId) : '');
    }
  }, [initialAssigneeId]);

  useEffect(() => {
    if ((subCategory === 'billing_lakshya' || subCategory === 'collection_lakshya') && activeTab === 'targets') {
      setActiveTab('board');
    }
  }, [subCategory, activeTab]);

  const [isInitialLoad, setIsInitialLoad] = useState(true);

  useEffect(() => {
    if (initialLeadId) {
      setSelectedLeadId(initialLeadId);
      if (onClearLeadId) onClearLeadId();
    }
  }, [initialLeadId]);

  // Load employees once on mount (never re-fetch on filter clicks!)
  useEffect(() => {
    let active = true;
    api.getEmployees(true)
      .then(res => { if (active) setEmployees(res || []); })
      .catch(err => console.error('Sales employees fetch error:', err));
    return () => { active = false; };
  }, []);

  const fetchGoalsOnly = useCallback(async () => {
    try {
      const lakshyaTypeParam = subCategory.includes('lakshya') ? subCategory.replace('_lakshya', '') : 'general';
      const goalsRes = await api.getSalesGoals(lakshyaTypeParam);
      setGoals(goalsRes || []);
    } catch (err) {
      console.error('Sales goals fetch error:', err);
    }
  }, [subCategory]);

  useEffect(() => {
    fetchGoalsOnly();
  }, [fetchGoalsOnly]);

  const fetchLeadsOnly = useCallback(async () => {
    const seq = ++leadsSeqRef.current;
    if (isInitialLoad && leads.length === 0) {
      setLoading(true);
    } else {
      setIsFilteringLeads(true);
    }
    try {
      const leadsRes = await api.getSalesLeads({
        category: subCategory,
        goal_id: selectedGoalId,
        stage: stageFilter,
        product_category: productFilter,
        lead_source: sourceFilter,
        region: regionFilter,
        priority: priorityFilter,
        assignee_id: assigneeFilter,
        search: debouncedSearch,
        date_filter: updateDateFilter,
        start_date: updateDateFilter === 'custom' ? updateStartDate : undefined,
        end_date: updateDateFilter === 'custom' ? updateEndDate : undefined,
        updated_by: updatedByFilter || undefined
      });
      if (seq === leadsSeqRef.current) {
        setLeads(leadsRes || []);
      }
    } catch (err) {
      console.error('Sales leads fetch error:', err);
    } finally {
      if (seq === leadsSeqRef.current) {
        setLoading(false);
        setIsInitialLoad(false);
        setIsFilteringLeads(false);
      }
    }
  }, [subCategory, selectedGoalId, stageFilter, productFilter, sourceFilter, regionFilter, priorityFilter, assigneeFilter, debouncedSearch, updateDateFilter, updateStartDate, updateEndDate, updatedByFilter]);

  const fetchAllData = useCallback(async () => {
    await Promise.all([fetchLeadsOnly(), fetchGoalsOnly()]);
    setUpdatesRefreshKey(k => k + 1);
  }, [fetchLeadsOnly, fetchGoalsOnly]);

  useEffect(() => {
    fetchLeadsOnly();
  }, [fetchLeadsOnly]);

  useEffect(() => {
    const handleUpdate = () => fetchAllData();
    window.addEventListener('sales-updated', handleUpdate);
    return () => {
      window.removeEventListener('sales-updated', handleUpdate);
    };
  }, [fetchAllData]);

  useEffect(() => {
    const shouldFetchUpdates = showUpdatesFeed || updateDateFilter !== 'all' || !!updatedByFilter;
    if (!shouldFetchUpdates) return;
    const seq = ++updatesSeqRef.current;
    const loadUpdates = async () => {
      setUpdatesLoading(true);
      try {
        const res = await api.getSalesUpdates({
          category: subCategory,
          date_filter: updateDateFilter,
          start_date: updateDateFilter === 'custom' ? updateStartDate : undefined,
          end_date: updateDateFilter === 'custom' ? updateEndDate : undefined,
          updated_by: updatedByFilter || undefined,
          search: debouncedSearch
        });
        if (seq === updatesSeqRef.current) {
          setUpdatesList(res?.updates || []);
          setHasLoadedUpdates(true);
        }
      } catch (err) {
        console.error('Sales updates fetch error:', err);
      } finally {
        if (seq === updatesSeqRef.current) {
          setUpdatesLoading(false);
        }
      }
    };
    loadUpdates();
  }, [showUpdatesFeed, subCategory, updateDateFilter, updateStartDate, updateEndDate, updatedByFilter, debouncedSearch, updatesRefreshKey]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    setDebouncedSearch(search);
  };

  const formatCurrency = (val) => {
    if (!val || isNaN(val)) return '₹0';
    if (val >= 10000000) return `₹${(parseFloat(val) / 10000000).toFixed(2)} Cr`;
    if (val >= 100000) return `₹${(parseFloat(val) / 100000).toFixed(2)} Lakh`;
    return `₹${parseFloat(val).toLocaleString('en-IN')}`;
  };

  // Metrics (Separating Lost Leads from Active Pipeline)
  const activeLeadsList = leads.filter(l => (l.priority || '').toLowerCase() !== 'lost');
  const lostLeadsList = leads.filter(l => (l.priority || '').toLowerCase() === 'lost');

  const totalValue = activeLeadsList.reduce((sum, l) => sum + (parseFloat(l.lead_value) || 0), 0);
  const lostValue = lostLeadsList.reduce((sum, l) => sum + (parseFloat(l.lead_value) || 0), 0);
  const wonLeads = activeLeadsList.filter(l => l.current_stage === 'order' || l.current_stage === 'billing');
  const avgProb = activeLeadsList.length > 0 ? Math.round(activeLeadsList.reduce((sum, l) => sum + (l.probability_pct || 0), 0) / activeLeadsList.length) : 0;
  const filteredSalesPerson = assigneeFilter
    ? employees.find(e => String(e.id) === String(assigneeFilter))
    : null;

  const canViewGeneral = (user?.role === 'admin' || user?.can_access_general_leads !== false) && (!filteredSalesPerson || filteredSalesPerson.can_access_general_leads !== false);
  const canViewOrder = (user?.role === 'admin' || user?.can_access_order_lakshya !== false) && (!filteredSalesPerson || filteredSalesPerson.can_access_order_lakshya !== false);
  const canViewBilling = (user?.role === 'admin' || user?.can_access_billing_lakshya !== false) && (!filteredSalesPerson || filteredSalesPerson.can_access_billing_lakshya !== false);
  const canViewCollection = (user?.role === 'admin' || user?.can_access_collection_lakshya !== false) && (!filteredSalesPerson || filteredSalesPerson.can_access_collection_lakshya !== false);
  const canEditSales = ['admin', 'sales_manager', 'sales_executive'].includes(user?.role);

  useEffect(() => {
    if (filteredSalesPerson) {
      if (subCategory === 'billing_lakshya' && !canViewBilling) {
        setSubCategory(canViewGeneral ? 'general' : canViewOrder ? 'order_lakshya' : 'general');
      } else if (subCategory === 'collection_lakshya' && !canViewCollection) {
        setSubCategory(canViewGeneral ? 'general' : canViewOrder ? 'order_lakshya' : 'general');
      } else if (subCategory === 'general' && !canViewGeneral) {
        setSubCategory(canViewOrder ? 'order_lakshya' : 'general');
      } else if ((subCategory === 'order_lakshya' || subCategory === 'lakshya') && !canViewOrder) {
        setSubCategory(canViewGeneral ? 'general' : 'general');
      }
    }
  }, [filteredSalesPerson, subCategory, canViewGeneral, canViewOrder, canViewBilling, canViewCollection]);

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-600 shrink-0">
            <TrendingUp className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl font-bold text-gray-900">Sales Pipeline Command Center</h1>
              {user?.role === 'admin' && (
                filteredSalesPerson ? (
                  <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 flex items-center gap-1">
                    👤 Sales View: {filteredSalesPerson.name}
                    <button
                      onClick={() => setAssigneeFilter('')}
                      className="ml-1 text-amber-700 hover:text-red-700 font-bold text-xs"
                      title="Clear employee filter (Return to Admin Master View)"
                    >
                      ✕
                    </button>
                  </span>
                ) : (
                  <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                    Admin Master View
                  </span>
                )
              )}
              {user?.role === 'sales_manager' && (
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                  Sales Manager View
                </span>
              )}
              {user?.role === 'sales_executive' && (
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-gray-100 text-gray-700 border border-gray-200">
                  Sales Executive • My Assigned Funnel
                </span>
              )}
              {!canEditSales && (
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 flex items-center gap-1">
                  👁️ Read-Only Sales Access
                </span>
              )}
            </div>
            <p className="text-xs text-gray-500 mt-0.5">
              {!canEditSales
                ? 'Viewing company sales pipeline, leads, and activity reports (read-only observer mode)'
                : user?.role === 'sales_executive'
                ? 'Managing your assigned client leads, stage progress, and personal activity logs'
                : subCategory === 'general'
                ? 'Track raw sales inquiries, general lead assignments, and initial contact progress'
                : subCategory === 'order_lakshya'
                ? 'Pre-order 7-stage target process linked directly to Order Target Goals & Sales Achievements'
                : subCategory === 'billing_lakshya'
                ? 'Post-order invoicing funnel and Billing Lakshya target progress'
                : 'Post-invoicing payment recovery and Collection Lakshya target progress'}
            </p>
          </div>
        </div>

        {/* Sub-filters Toggle */}
        <div className="flex items-center bg-gray-100 p-1 rounded-lg border border-gray-200 flex-wrap gap-0.5">
          {canViewGeneral && (
            <button
              onClick={() => { setSubCategory('general'); setSelectedGoalId(null); }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all ${subCategory === 'general' ? 'bg-white text-gray-900 shadow-xs font-bold' : 'text-gray-600 hover:text-gray-900'}`}
            >
              📋 General Inquiries
            </button>
          )}
          {canViewOrder && (
            <button
              onClick={() => { setSubCategory('order_lakshya'); setSelectedGoalId(null); }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all ${subCategory === 'order_lakshya' || subCategory === 'lakshya' ? 'bg-white text-amber-700 font-bold shadow-xs' : 'text-gray-600 hover:text-gray-900'}`}
            >
              🎯 Order Lakshya (Hot Prospects)
            </button>
          )}
          {canViewBilling && (
            <button
              onClick={() => { setSubCategory('billing_lakshya'); setSelectedGoalId(null); }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all ${subCategory === 'billing_lakshya' ? 'bg-white text-blue-700 font-bold shadow-xs' : 'text-gray-600 hover:text-gray-900'}`}
            >
              📄 Billing Lakshya
            </button>
          )}
          {canViewCollection && (
            <button
              onClick={() => { setSubCategory('collection_lakshya'); setSelectedGoalId(null); }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all ${subCategory === 'collection_lakshya' ? 'bg-white text-emerald-700 font-bold shadow-xs' : 'text-gray-600 hover:text-gray-900'}`}
            >
              💰 Collection Lakshya
            </button>
          )}
        </div>
      </div>

      {(subCategory === 'order_lakshya' || subCategory === 'lakshya') && (
        <div className="bg-amber-50 border border-amber-300/80 rounded-xl p-3.5 flex items-center justify-between gap-3 text-xs text-amber-900 shadow-xs">
          <div className="flex items-center gap-2.5">
            <span className="text-xl">🔥</span>
            <div>
              <h4 className="font-bold text-sm text-amber-950">Order Lakshya — Hot Prospects Funnel</h4>
              <p className="text-[11px] text-amber-800">Track all high-priority hot prospects, qualified inquiries, and key conversion stages targeting immediate order closure.</p>
            </div>
          </div>
          <span className="text-[10px] font-bold uppercase tracking-wider bg-amber-200/80 text-amber-900 px-2.5 py-1 rounded-md border border-amber-300 shrink-0">
            🔥 Hot Prospects Active
          </span>
        </div>
      )}

      {/* Target Goal Containers Section (Unified for ALL 4 sub-categories) */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-5 space-y-4 animate-in fade-in">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2 text-gray-900">
            <Target className="w-5 h-5 text-amber-600" />
            <h3 className="font-bold text-sm">
              {subCategory === 'general' ? 'General Inquiries Containers' :
               subCategory === 'order_lakshya' || subCategory === 'lakshya' ? 'Order Lakshya Goal Containers (Hot Prospects)' :
               subCategory === 'billing_lakshya' ? 'Billing Lakshya Goal Containers' :
               'Collection Lakshya Goal Containers'}
            </h3>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {user?.role === 'admin' && !assigneeFilter && (subCategory === 'general' || subCategory === 'order_lakshya' || subCategory === 'lakshya') && (
              <button
                onClick={() => setShowTargetModal(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-amber-50 text-amber-800 border border-amber-300 rounded-lg hover:bg-amber-100 transition-colors text-xs font-semibold"
              >
                <Target className="w-3.5 h-3.5 text-amber-600" />
                Define Targets
              </button>
            )}
            {user?.role === 'admin' && !assigneeFilter && (
              <button
                onClick={() => { setEditingGoal(null); setShowGoalModal(true); }}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-amber-600 text-white rounded-lg hover:bg-amber-700 transition-colors shadow-xs text-xs font-semibold"
              >
                <Plus className="w-3.5 h-3.5" />
                Create {subCategory === 'general' ? 'Company' : (subCategory === 'order_lakshya' || subCategory === 'lakshya' ? 'Company Order' : (subCategory === 'billing_lakshya' ? 'Company Billing' : 'Company Collection'))} Goal
              </button>
            )}
            {canEditSales && (
              <button
                onClick={() => { setEditingLead(null); setShowLeadModal(true); }}
                className="flex items-center gap-1.5 px-3.5 py-1.5 bg-amber-700 text-white rounded-lg hover:bg-amber-800 transition-colors shadow-xs text-xs font-semibold"
              >
                <Plus className="w-3.5 h-3.5" />
                New Lead
              </button>
            )}
          </div>
        </div>

          {(() => {
            const companyGoals = goals.filter(g => g.goal_scope === 'company' || (!g.goal_scope && !g.assigned_user_id));
            const individualGoals = goals.filter(g => g.goal_scope === 'individual' || g.assigned_user_id);

            const renderGoalCard = (g) => {
              const isSelected = selectedGoalId === g.id;
              const targetVal = parseFloat(g.target_value) || 0;
              
              const goalLeads = leads.filter(l => l.goal_id === g.id);
              const currentVal = assigneeFilter
                ? goalLeads.reduce((sum, l) => sum + (parseFloat(l.lead_value) || 0), 0)
                : (parseFloat(g.current_value) || 0);
              const totalLeadsCount = assigneeFilter ? goalLeads.length : (g.total_leads || 0);
              const wonLeadsCount = assigneeFilter
                ? goalLeads.filter(l => l.current_stage === 'order' || l.current_stage === 'billing').length
                : (g.won_leads || 0);

              const pct = targetVal > 0 ? Math.min(100, Math.round((currentVal / targetVal) * 100)) : 0;

              return (
                <div
                  key={g.id}
                  onClick={() => setSelectedGoalId(isSelected ? null : g.id)}
                  className={`p-3 rounded-xl border cursor-pointer transition-all min-w-[280px] max-w-[320px] shrink-0 flex flex-col justify-between ${
                    isSelected
                      ? 'bg-amber-50/80 border-amber-400 ring-2 ring-amber-400/30 shadow-xs'
                      : 'bg-gray-50/80 border-gray-200 hover:bg-white hover:shadow-xs'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between mb-1 gap-2">
                      <h4 className="font-semibold text-xs text-gray-900 truncate flex-1" title={g.name}>{g.name}</h4>
                      <div className="flex items-center gap-1 shrink-0 flex-wrap justify-end" onClick={(e) => e.stopPropagation()}>
                        <span className={`text-[10px] uppercase font-bold px-1.5 py-0.5 rounded ${
                          g.goal_scope === 'individual' || g.assigned_user_id
                            ? 'bg-purple-100 text-purple-900 border border-purple-200'
                            : 'bg-amber-100 text-amber-900 border border-amber-200'
                        }`}>
                          {g.goal_scope === 'individual' || g.assigned_user_id
                            ? `👤 ${g.assigned_user_name || 'Individual'}`
                            : '🏢 Company'}
                        </span>
                        <span className="text-[10px] uppercase font-semibold px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 border border-gray-200">
                          {g.period_type}
                        </span>
                        {user?.role === 'admin' && !assigneeFilter && (
                          <div className="flex items-center gap-0.5 ml-0.5">
                            <button
                              onClick={() => { setEditingGoal(g); setShowGoalModal(true); }}
                              className="p-1 hover:bg-amber-100 rounded text-gray-500 hover:text-amber-700 transition-colors"
                              title="Edit Goal"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={async () => {
                                if (window.confirm(`Delete Lakshya goal "${g.name}"?`)) {
                                  try {
                                    await api.deleteSalesGoal(g.id);
                                    if (selectedGoalId === g.id) setSelectedGoalId(null);
                                    fetchAllData();
                                  } catch (err) {
                                    alert(err.message || 'Failed to delete goal');
                                  }
                                }
                              }}
                              className="p-1 hover:bg-red-100 rounded text-gray-500 hover:text-red-600 transition-colors"
                              title="Delete Goal"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Project & Category Specifications Tags */}
                    {(g.project_name || g.product_category || g.region || g.target_order_value_min > 0) && (
                      <div className="flex items-center gap-1.5 flex-wrap my-1.5">
                        {g.project_name && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-blue-50 text-blue-800 border border-blue-200" title={`Project/Client: ${g.project_name}`}>
                            📁 {g.project_name}
                          </span>
                        )}
                        {g.product_category && g.product_category !== 'general' && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 border border-gray-200 capitalize">
                            🏷️ {g.product_category.replace('_', ' ')}
                          </span>
                        )}
                        {g.target_order_value_min > 0 && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200">
                            Min Deal: {formatCurrency(g.target_order_value_min)}
                          </span>
                        )}
                      </div>
                    )}

                    {g.specifications && (
                      <p className="text-[11px] text-gray-600 line-clamp-1 italic bg-amber-50/50 p-1.5 rounded border border-amber-100/60 my-1">
                        📝 {g.specifications}
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5 text-xs text-gray-600 mt-2">
                    <div className="flex items-center justify-between">
                      <span>Revenue Progress:</span>
                      <strong className="text-amber-700 font-bold">{formatCurrency(currentVal)} / {formatCurrency(targetVal)}</strong>
                    </div>

                    {/* Progress Bar */}
                    <div className="w-full bg-gray-200 h-1.5 rounded-full overflow-hidden">
                      <div className="bg-amber-500 h-full transition-all" style={{ width: `${pct}%` }} />
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-gray-500 pt-1">
                      <span>{totalLeadsCount} Leads • {wonLeadsCount} Won</span>
                      <span className="font-bold text-amber-700">{pct}% Achieved</span>
                    </div>
                  </div>
                </div>
              );
            };

            if (goals.length === 0) {
              return (
                <p className="text-xs text-gray-500 italic py-2">
                  No {subCategory.replace('_lakshya', '')} goals created yet.
                </p>
              );
            }

            return (
              <div className="space-y-4">
                {/* Company Goals Section */}
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-bold text-gray-700 uppercase tracking-wider mb-2">
                    <span>🏢 Company Goals ({companyGoals.length})</span>
                  </div>
                  {companyGoals.length === 0 ? (
                    <p className="text-xs text-gray-400 italic bg-gray-50 p-2.5 rounded-lg border border-dashed border-gray-200">
                      No company-wide goals defined.
                    </p>
                  ) : (
                    <div className="flex gap-3 overflow-x-auto pb-2 scrollbar-thin">
                      {companyGoals.map(renderGoalCard)}
                    </div>
                  )}
                </div>

                {/* Individual Goals Section */}
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-bold text-gray-700 uppercase tracking-wider mb-2">
                    <span>👤 Individual Sales Person Goals ({individualGoals.length})</span>
                  </div>
                  {individualGoals.length === 0 ? (
                    <p className="text-xs text-gray-400 italic bg-gray-50 p-2.5 rounded-lg border border-dashed border-gray-200">
                      No individual sales person goals assigned yet.
                    </p>
                  ) : (
                    <div className="flex gap-3 overflow-x-auto pb-2 scrollbar-thin">
                      {individualGoals.map(renderGoalCard)}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {selectedGoalId && (
            <div className="bg-amber-50 border border-amber-300 p-2.5 rounded-lg flex items-center justify-between text-xs text-amber-900 animate-in fade-in">
              <span className="font-medium flex items-center gap-1.5">
                <Target className="w-4 h-4 text-amber-600 shrink-0" />
                Filtered by Goal: <strong>{goals.find(g => g.id === selectedGoalId)?.name || 'Selected Goal'}</strong> — Showing only leads linked to this target.
              </span>
              <button
                onClick={() => setSelectedGoalId(null)}
                className="px-2.5 py-1 bg-amber-200 hover:bg-amber-300 text-amber-900 font-bold rounded-md text-xs transition-colors shrink-0 ml-2"
              >
                Clear Filter (Show All Leads) ✕
              </button>
            </div>
          )}
        </div>

      {/* Summary Metric Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-3.5 flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-gray-100 flex items-center justify-center text-gray-600 shrink-0">
            <Briefcase className="w-4 h-4" />
          </div>
          <div>
            <div className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider">Active Leads</div>
            <div className="text-lg font-bold text-gray-900">{activeLeadsList.length}</div>
          </div>
        </div>

        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-3.5 flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-amber-50 flex items-center justify-center text-amber-600 shrink-0">
            <TrendingUp className="w-4 h-4" />
          </div>
          <div>
            <div className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider">Pipeline Value</div>
            <div className="text-lg font-bold text-amber-700">{formatCurrency(totalValue)}</div>
          </div>
        </div>

        <div className="bg-white rounded-xl shadow-sm border border-red-200/80 bg-red-50/20 p-3.5 flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-red-100 flex items-center justify-center text-red-600 shrink-0">
            <TrendingUp className="w-4 h-4 rotate-180" />
          </div>
          <div>
            <div className="text-[10px] font-semibold text-red-600 uppercase tracking-wider flex items-center gap-1">
              Lost Pipeline
              <span className="text-[9px] font-bold px-1 py-0.2 rounded bg-red-200 text-red-800">{lostLeadsList.length}</span>
            </div>
            <div className="text-lg font-bold text-red-700">{formatCurrency(lostValue)}</div>
          </div>
        </div>

        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-3.5 flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-emerald-50 flex items-center justify-center text-emerald-600 shrink-0">
            <CheckCircle2 className="w-4 h-4" />
          </div>
          <div>
            <div className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider">Won Leads</div>
            <div className="text-lg font-bold text-emerald-800">{wonLeads.length}</div>
          </div>
        </div>

        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-3.5 flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-gray-100 flex items-center justify-center text-gray-600 shrink-0">
            <Award className="w-4 h-4" />
          </div>
          <div>
            <div className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider">Avg Probability</div>
            <div className="text-lg font-bold text-gray-900">{avgProb}%</div>
          </div>
        </div>
      </div>

      {/* Navigation & Toolbar */}
      <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 border-b border-gray-100 pb-3">
          <div className="flex gap-2 flex-wrap">
            <button
              onClick={() => setActiveTab('board')}
              className={`px-4 py-2 text-xs font-semibold rounded-lg transition-all ${activeTab === 'board' ? 'bg-amber-600 text-white shadow-xs' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}
            >
              {subCategory === 'billing_lakshya' ? 'Billing Funnel Board' : subCategory === 'collection_lakshya' ? 'Collection Funnel Board' : '7-Stage Pipeline Board'}
            </button>
            <button
              onClick={() => setActiveTab('report')}
              className={`px-4 py-2 text-xs font-semibold rounded-lg transition-all ${activeTab === 'report' ? 'bg-amber-600 text-white shadow-xs' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}
            >
              Monthly Cycle Report
            </button>
            {(subCategory === 'order_lakshya' || subCategory === 'lakshya' || subCategory === 'general') && (
              <button
                onClick={() => setActiveTab('targets')}
                className={`px-4 py-2 text-xs font-semibold rounded-lg transition-all ${activeTab === 'targets' ? 'bg-amber-600 text-white shadow-xs' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}
              >
                🎯 Target Performance
              </button>
            )}
          </div>
        </div>

        {/* Filters */}
        {activeTab === 'board' && (
          <div className="grid grid-cols-1 sm:grid-cols-7 gap-2">
            <div className="sm:col-span-1">
              <form onSubmit={handleSearchSubmit} className="relative">
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search leads..."
                  className="input-field text-xs pl-8 bg-gray-50"
                />
                <Search className="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-3" />
              </form>
            </div>

            <div>
              {user?.role === 'sales_executive' ? (
                <div className="input-field text-xs bg-gray-100 text-gray-700 flex items-center justify-between font-medium cursor-not-allowed select-none">
                  <span>👤 My Assigned Leads</span>
                </div>
              ) : (
                <select value={assigneeFilter} onChange={(e) => setAssigneeFilter(e.target.value)} className="input-field text-xs bg-gray-50">
                  <option value="">All Sales People</option>
                  {(() => {
                    const salesPeople = employees.filter(e => e.role === 'sales_manager' || e.role === 'sales_executive' || (e.can_access_sales && e.role !== 'admin'));
                    const displayList = salesPeople.length > 0 ? salesPeople : employees.filter(e => e.role !== 'admin');
                    return displayList.map(emp => (
                      <option key={emp.id} value={emp.id}>{emp.name}</option>
                    ));
                  })()}
                </select>
              )}
            </div>

            <div>
              <select value={stageFilter} onChange={(e) => setStageFilter(e.target.value)} className="input-field text-xs bg-gray-50">
                <option value="">All Stages</option>
                {STAGES.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
              </select>
            </div>

            <div>
              <select value={productFilter} onChange={(e) => setProductFilter(e.target.value)} className="input-field text-xs bg-gray-50">
                <option value="">Product Choice (All)</option>
                <option value="home_automation">Home Automation</option>
                <option value="fire_ready">Fire-ready</option>
                <option value="victofire">VictoFire</option>
                {/* Custom product category support */}
                {Array.from(new Set(leads.map(l => l.product_category).filter(p => p && !['home_automation', 'fire_ready', 'firesafety', 'victofire'].includes(p)))).map(p => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
            </div>

            <div>
              <select value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)} className="input-field text-xs bg-gray-50">
                <option value="">All Sources</option>
                {SOURCES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            </div>

            <div>
              <select value={regionFilter} onChange={(e) => setRegionFilter(e.target.value)} className="input-field text-xs bg-gray-50">
                <option value="">All Regions</option>
                {REGIONS.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
              </select>
            </div>

            <div>
              <select value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value)} className="input-field text-xs bg-gray-50">
                <option value="">All Priorities</option>
                <option value="active">🟢 Active</option>
                <option value="highly_active">⚡ Highly Active</option>
                <option value="regular">🔷 Regular</option>
                <option value="dormant">🌙 Dormant</option>
                <option value="lost">❌ Lost</option>
              </select>
            </div>
          </div>
        )}

        {/* Updates Date & Actor Filter Strip (Who updated what & when) */}
        {activeTab === 'board' && (
          <div className="pt-3 border-t border-gray-100 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1 bg-gray-50 border border-gray-200 rounded-lg p-1">
                <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500 px-1.5 flex items-center gap-1">
                  <Clock className="w-3 h-3 text-amber-600" />
                  Updates:
                </span>
                {[
                  { key: 'all', label: 'All' },
                  { key: 'today', label: 'Today' },
                  { key: 'yesterday', label: 'Yesterday' },
                  { key: 'week', label: 'Week' },
                  { key: 'custom', label: 'Custom' }
                ].map(opt => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => {
                      setUpdateDateFilter(opt.key);
                      if (opt.key !== 'all') setShowUpdatesFeed(true);
                    }}
                    className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors ${
                      updateDateFilter === opt.key
                        ? 'bg-amber-500 text-white shadow-2xs'
                        : 'text-gray-600 hover:bg-gray-200/70'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {updateDateFilter === 'custom' && (
                <div className="inline-flex items-center gap-1.5 text-xs">
                  <input
                    type="date"
                    value={updateStartDate}
                    onChange={(e) => setUpdateStartDate(e.target.value)}
                    className="px-2 py-1 text-xs border border-gray-200 rounded-lg bg-gray-50 text-gray-700"
                    title="From date"
                  />
                  <span className="text-gray-400 text-[11px]">to</span>
                  <input
                    type="date"
                    value={updateEndDate}
                    onChange={(e) => setUpdateEndDate(e.target.value)}
                    className="px-2 py-1 text-xs border border-gray-200 rounded-lg bg-gray-50 text-gray-700"
                    title="To date"
                  />
                </div>
              )}

              <select
                value={updatedByFilter}
                onChange={(e) => {
                  setUpdatedByFilter(e.target.value);
                  if (e.target.value) setShowUpdatesFeed(true);
                }}
                className="px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg bg-gray-50 text-gray-700 font-medium focus:outline-none focus:ring-2 focus:ring-amber-400/50"
                title="Filter by who made the update"
              >
                <option value="">Updated By: Anyone</option>
                {employees.map(emp => (
                  <option key={emp.id} value={emp.id}>
                    {emp.name}{emp.role ? ` (${emp.role.replace(/_/g, ' ')})` : ''}{emp.is_active === false ? ' [Left]' : ''}
                  </option>
                ))}
              </select>

              {(updateDateFilter !== 'all' || updatedByFilter) && (
                <button
                  type="button"
                  onClick={() => {
                    setUpdateDateFilter('all');
                    setUpdateStartDate('');
                    setUpdateEndDate('');
                    setUpdatedByFilter('');
                  }}
                  className="px-2.5 py-1.5 text-xs font-semibold text-gray-600 hover:text-red-600 hover:bg-red-50 border border-gray-200 rounded-lg transition-colors flex items-center gap-1"
                >
                  <X className="w-3 h-3" />
                  Clear
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowUpdatesFeed(prev => !prev)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors flex items-center gap-1.5 ${
                showUpdatesFeed
                  ? 'bg-amber-50 text-amber-800 border-amber-300'
                  : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'
              }`}
            >
              <History className="w-3.5 h-3.5 text-amber-600" />
              {showUpdatesFeed ? 'Hide Updates Feed' : 'View Updates Feed'}
              {(showUpdatesFeed || updateDateFilter !== 'all' || updatedByFilter) && (
                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200 tabular-nums transition-opacity duration-150 ${updatesLoading ? 'opacity-60' : 'opacity-100'}`}>
                  {hasLoadedUpdates ? updatesList.length : '0'}
                </span>
              )}
            </button>
          </div>
        )}
      </div>

      {/* Collapsible Updates Feed — Shows exact who changed what in which prospect */}
      {activeTab === 'board' && showUpdatesFeed && (
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
          <div className="px-4 py-3 border-b border-gray-100 bg-gray-50/70 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-amber-600" />
              <h3 className="text-xs font-bold text-gray-900 uppercase tracking-wide">
                Prospect Updates Log
                {updateDateFilter !== 'all' && (
                  <span className="ml-2 normal-case font-semibold text-amber-700">
                    ({updateDateFilter === 'today' ? 'Today' : updateDateFilter === 'yesterday' ? 'Yesterday' : updateDateFilter === 'week' ? 'Last 7 Days' : 'Custom Range'})
                  </span>
                )}
              </h3>
              {updatedByFilter && (
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                  By: {employees.find(e => String(e.id) === String(updatedByFilter))?.name || 'User'}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 text-[11px] text-gray-500">
              <span>{updatesList.length} {updatesList.length === 1 ? 'update' : 'updates'} • Click any row to open prospect</span>
              <button
                type="button"
                onClick={() => setShowUpdatesFeed(false)}
                className="p-1 text-gray-400 hover:text-gray-700 rounded hover:bg-gray-200/60"
                title="Close feed"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {!hasLoadedUpdates && updatesLoading ? (
            <div className="p-6 text-center text-xs text-gray-500">Loading updates…</div>
          ) : updatesList.length === 0 ? (
            <div className={`p-6 text-center text-xs text-gray-500 italic transition-opacity duration-150 ${updatesLoading ? 'opacity-60' : 'opacity-100'}`}>
              No updates found for the selected filter.
            </div>
          ) : (
            <div className={`max-h-72 overflow-y-auto divide-y divide-gray-100 transition-opacity duration-150 ${updatesLoading ? 'opacity-60' : 'opacity-100'}`}>
              {updatesList.map(ev => {
                const meta = UPDATE_EVENT_META[ev.event_type] || { label: ev.event_type, cls: 'bg-gray-100 text-gray-700 border-gray-200' };
                const fromLabel = ev.from_stage ? (STAGE_LABEL_MAP[ev.from_stage] || ev.from_stage.replace(/_/g, ' ')) : '';
                const toLabel = ev.to_stage ? (STAGE_LABEL_MAP[ev.to_stage] || ev.to_stage.replace(/_/g, ' ')) : '';
                const stageMoveText = ev.event_type === 'stage_change'
                  ? (fromLabel ? `${fromLabel} → ${toLabel}` : `Moved to ${toLabel}`)
                  : ev.event_type === 'activity' && fromLabel
                  ? `${fromLabel.replace(/\b\w/g, c => c.toUpperCase())}`
                  : '';

                return (
                  <button
                    key={ev.event_id}
                    type="button"
                    onClick={() => openLeadWithFocus(ev)}
                    className="w-full text-left px-4 py-2.5 hover:bg-amber-50/40 transition-colors flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${meta.cls}`}>
                          {meta.label}
                        </span>
                        <span className="text-xs font-bold text-gray-900 truncate">
                          {ev.lead_title}
                        </span>
                        {stageMoveText && (
                          <span className="text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200/80 px-1.5 py-0.5 rounded">
                            {stageMoveText}
                          </span>
                        )}
                      </div>
                      {ev.detail && (
                        <p className="text-xs text-gray-600 line-clamp-1">
                          {ev.detail}
                        </p>
                      )}
                      <div className="text-[11px] text-gray-500 flex items-center gap-2 flex-wrap">
                        <span>
                          Updated by <strong className="text-gray-700">{ev.actor_name || 'System'}</strong>
                        </span>
                        <span>•</span>
                        <span>{formatUpdateTimeIST(ev.event_at)}</span>
                        {ev.current_stage && (
                          <>
                            <span>•</span>
                            <span className="capitalize">Stage: {STAGE_LABEL_MAP[ev.current_stage] || ev.current_stage.replace(/_/g, ' ')}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-gray-300 shrink-0 mt-1" />
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Main Content Area */}
      {loading && leads.length === 0 ? (
        <div className="p-12 text-center text-gray-500">
          <div className="w-8 h-8 border-2 border-amber-600 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
          Loading sales data...
        </div>
      ) : activeTab === 'board' ? (
        <div className={`transition-opacity duration-150 ${isFilteringLeads ? 'opacity-70' : 'opacity-100'}`}>
          <SalesPipelineBoard
            leads={leads}
            onLeadClick={(l) => { setSelectedLeadFocus(null); setSelectedLeadId(l.id); }}
            onEditLead={canEditSales ? (l) => { setEditingLead(l); setShowLeadModal(true); } : null}
            onDeleteLead={canEditSales ? async (l) => {
              if (window.confirm(`Delete lead "${l.title}"?`)) {
                await api.deleteSalesLead(l.id);
                fetchAllData();
              }
            } : null}
            userRole={user?.role}
            subCategory={subCategory}
            canEditSales={canEditSales}
          />
        </div>
      ) : activeTab === 'report' ? (
        <SalesMonthlyReport assigneeId={assigneeFilter || (user?.role !== 'admin' && user?.role !== 'manager' ? user?.id : '')} />
      ) : (
        <SalesTargetDashboard
          user={user}
          employees={employees}
          lakshyaType={subCategory.includes('lakshya') ? subCategory.replace('_lakshya', '') : 'order'}
          assigneeId={assigneeFilter || (user?.role !== 'admin' && user?.role !== 'manager' ? user?.id : '')}
          canEditSales={canEditSales}
        />
      )}

      {/* Modals */}
      <SalesLeadModal
        isOpen={showLeadModal}
        onClose={() => setShowLeadModal(false)}
        onSave={fetchAllData}
        editingLead={editingLead}
        employees={employees}
        goals={goals}
        user={user}
        initialCategory={subCategory}
        initialGoalId={selectedGoalId}
        initialSource={sourceFilter}
        initialRegion={regionFilter}
        initialPriority={priorityFilter}
      />

      <SalesGoalModal
        isOpen={showGoalModal}
        onClose={() => setShowGoalModal(false)}
        onSave={fetchAllData}
        editingGoal={editingGoal}
        lakshyaType={subCategory.replace('_lakshya', '')}
        employees={employees}
      />

      <SalesTargetModal
        isOpen={showTargetModal}
        onClose={() => setShowTargetModal(false)}
        onSave={fetchAllData}
        employees={employees}
        lakshyaType={subCategory.includes('lakshya') ? subCategory.replace('_lakshya', '') : 'order'}
      />

      <SalesLeadDetailModal
        leadId={selectedLeadId}
        isOpen={!!selectedLeadId}
        initialFocus={selectedLeadFocus}
        onClose={() => { setSelectedLeadId(null); setSelectedLeadFocus(null); }}
        user={user}
        onUpdated={fetchAllData}
        canEditSales={canEditSales}
      />
    </div>
  );
}
