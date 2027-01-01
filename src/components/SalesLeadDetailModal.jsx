import { useState, useEffect } from 'react';
import { api } from '../lib/api';
import {
  X, Briefcase, ChevronRight, Check, AlertCircle, ShieldAlert, AlertTriangle,
  Users, Plus, Star, Trash2, Edit3, MessageSquare,
  Clock, Calendar, Activity, TrendingUp, TrendingDown, Phone, Mail, Building, Tag, MapPin, User, Compass
} from 'lucide-react';

const ORDER_STAGES = [
  'suspect', 'prospect', 'presentation', 'demo', 'spec_tender', 'enquiry', 'quotation', 'design_optimisation', 'negotiation', 'pending_order_receipts'
];

const BILLING_STAGES = [
  'proforma_invoice', 'tax_invoice', 'billing_approved', 'payment_pending'
];

const COLLECTION_STAGES = [
  'payment_due', 'followup', 'partially_collected', 'fully_collected'
];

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

  proforma_invoice: 'Proforma Invoice',
  tax_invoice: 'Tax Invoice',
  billing_approved: 'Billing Approved',
  payment_pending: 'Payment Pending',

  payment_due: 'Payment Due',
  followup: 'Collection Followup',
  partially_collected: 'Partially Collected',
  fully_collected: 'Fully Collected'
};

const CONTACT_ROLES = [
  { value: 'technical_head', label: '🔧 Technical Head' },
  { value: 'management', label: '👔 Management' },
  { value: 'procurement', label: '📋 Procurement' },
  { value: 'architect', label: '📐 Architect' },
  { value: 'consultant', label: '🏢 Consultant' },
  { value: 'project_manager', label: '📊 Project Manager' },
  { value: 'finance', label: '💰 Finance' },
  { value: 'other', label: '📌 Other' }
];

const ACTIVITY_TYPES = [
  { value: 'call', label: '📞 Call' },
  { value: 'meeting', label: '🤝 Meeting' },
  { value: 'email', label: '📧 Email' },
  { value: 'site_visit', label: '🏗️ Site Visit' },
  { value: 'presentation', label: '📊 Presentation' },
  { value: 'negotiation', label: '💬 Negotiation' },
  { value: 'follow_up', label: '🔄 Follow Up' },
  { value: 'document_shared', label: '📄 Document Shared' },
  { value: 'positive_event', label: '✅ Positive Event' },
  { value: 'negative_event', label: '⚠️ Negative Event' }
];

const NEGATIVE_REASONS = [
  { value: 'client_delay', label: '⏳ Client Requested Delay' },
  { value: 'competitor_entered', label: '⚔️ Competitor Entered' },
  { value: 'budget_cut', label: '💰 Budget Cut' },
  { value: 'contact_changed', label: '👤 Contact Person Changed' }
];

export default function SalesLeadDetailModal({ leadId, isOpen, onClose, user, onUpdated, canEditSales = true, initialFocus = null }) {
  const canEdit = canEditSales && ['admin', 'sales_manager', 'sales_executive'].includes(user?.role);
  const [lead, setLead] = useState(null);
  const [activeTab, setActiveTab] = useState('pipeline'); // 'pipeline' | 'contacts' | 'daily-logs' | 'timeline' | 'strategy'
  const [highlightedItemKey, setHighlightedItemKey] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Stage move state
  const [targetStage, setTargetStage] = useState('');
  const [stageNotes, setStageNotes] = useState('');
  const [movingStage, setMovingStage] = useState(false);

  // Strategy state
  const [strategyText, setStrategyText] = useState('');
  const [savingStrategy, setSavingStrategy] = useState(false);
  const [strategySaved, setStrategySaved] = useState(false);
  const [isEditingStrategy, setIsEditingStrategy] = useState(false);

  // History note editing state
  const [editingHistoryId, setEditingHistoryId] = useState(null);
  const [editHistoryNoteText, setEditHistoryNoteText] = useState('');
  const [savingHistoryNote, setSavingHistoryNote] = useState(false);

  // Contact form state
  const [showContactForm, setShowContactForm] = useState(false);
  const [editingContact, setEditingContact] = useState(null);
  const [contactForm, setContactForm] = useState({
    contact_name: '', contact_role: '', contact_email: '', contact_phone: '', company_name: '', is_leverage: false, notes: ''
  });

  // Daily log state
  const [dailyLogs, setDailyLogs] = useState([]);
  const [logContent, setLogContent] = useState('');
  const [logDate, setLogDate] = useState(new Date().toISOString().split('T')[0]);
  const [commentText, setCommentText] = useState({});

  // Activity form state
  const [showActivityForm, setShowActivityForm] = useState(false);
  const [editingActivityId, setEditingActivityId] = useState(null);
  const [activityForm, setActivityForm] = useState({
    activity_type: 'call', negative_reason: '', title: '', description: '', probability_change: 0, activity_date: new Date().toISOString().split('T')[0]
  });

  // Problems & Leverage state
  const [problems, setProblems] = useState([]);
  const [loadingProblems, setLoadingProblems] = useState(false);
  const [showProblemForm, setShowProblemForm] = useState(false);
  const [problemForm, setProblemForm] = useState({
    issue_type: 'problem',
    title: '',
    description: ''
  });
  const [submittingProblem, setSubmittingProblem] = useState(false);
  const [replyTextMap, setReplyTextMap] = useState({});
  const [submittingReplyMap, setSubmittingReplyMap] = useState({});
  const [problemFilter, setProblemFilter] = useState('all');

  useEffect(() => {
    if (isOpen && leadId) {
      if (initialFocus?.tab) {
        setActiveTab(initialFocus.tab);
        if (initialFocus.tab === 'strategy_problems') {
          setProblemFilter('all');
        }
      } else {
        setActiveTab('pipeline');
      }
      fetchLeadDetails();
    }
    const handleSalesUpdate = () => {
      if (isOpen && leadId) fetchLeadDetails();
    };
    window.addEventListener('sales-updated', handleSalesUpdate);
    return () => window.removeEventListener('sales-updated', handleSalesUpdate);
  }, [isOpen, leadId, initialFocus?.seq]);

  useEffect(() => {
    if (!isOpen || !initialFocus?.itemType || !initialFocus?.itemId) return;
    if (initialFocus.itemType === 'lead' || initialFocus.itemType === 'log') return;
    if (loading) return;
    if (initialFocus.tab === 'strategy_problems' && loadingProblems) return;
    const domId = `sales-item-${initialFocus.itemType}-${initialFocus.itemId}`;
    const timer = setTimeout(() => {
      const el = document.getElementById(domId);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setHighlightedItemKey(`${initialFocus.itemType}-${initialFocus.itemId}`);
      }
    }, 120);
    const clearTimer = setTimeout(() => setHighlightedItemKey(''), 3600);
    return () => {
      clearTimeout(timer);
      clearTimeout(clearTimer);
    };
  }, [isOpen, initialFocus?.seq, loading, loadingProblems, activeTab, lead?.id, problems.length]);

  const fetchLeadDetails = async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api.getSalesLead(leadId);
      setLead(data);
      setTargetStage(data.current_stage);
      setStrategyText(data.strategy || '');
      fetchDailyLogs();
      fetchProblems();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const fetchProblems = async () => {
    if (!leadId) return;
    setLoadingProblems(true);
    try {
      const data = await api.getSalesLeadProblems(leadId);
      setProblems(data || []);
    } catch (err) {
      console.error('Failed to fetch problems:', err);
    } finally {
      setLoadingProblems(false);
    }
  };

  const handleCreateProblem = async (e) => {
    if (e) e.preventDefault();
    if (!problemForm.title.trim() || !problemForm.description.trim()) return;
    setSubmittingProblem(true);
    try {
      await api.createSalesLeadProblem(lead.id, problemForm);
      setProblemForm({ issue_type: 'problem', title: '', description: '' });
      setShowProblemForm(false);
      fetchProblems();
    } catch (err) {
      setError(err.message || 'Failed to create problem entry');
    } finally {
      setSubmittingProblem(false);
    }
  };

  const handleStatusChange = async (problemId, newStatus) => {
    try {
      await api.updateSalesLeadProblemStatus(lead.id, problemId, newStatus);
      fetchProblems();
    } catch (err) {
      setError(err.message || 'Failed to update problem status');
    }
  };

  const handleCreateReply = async (problemId) => {
    const text = replyTextMap[problemId];
    if (!text || !text.trim()) return;
    setSubmittingReplyMap(prev => ({ ...prev, [problemId]: true }));
    try {
      await api.createSalesLeadProblemReply(lead.id, problemId, text);
      setReplyTextMap(prev => ({ ...prev, [problemId]: '' }));
      fetchProblems();
    } catch (err) {
      setError(err.message || 'Failed to post reply');
    } finally {
      setSubmittingReplyMap(prev => ({ ...prev, [problemId]: false }));
    }
  };

  const handleDeleteProblem = async (problemId) => {
    if (!window.confirm('Are you sure you want to delete this issue thread?')) return;
    try {
      await api.deleteSalesLeadProblem(lead.id, problemId);
      fetchProblems();
    } catch (err) {
      setError(err.message || 'Failed to delete problem entry');
    }
  };

  const handleSaveStrategy = async (e) => {
    if (e) e.preventDefault();
    setSavingStrategy(true);
    setError('');
    setStrategySaved(false);
    try {
      await api.updateSalesLeadStrategy(lead.id, strategyText);
      setStrategySaved(true);
      setIsEditingStrategy(false);
      fetchLeadDetails();
      if (onUpdated) onUpdated();
      setTimeout(() => setStrategySaved(false), 3000);
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingStrategy(false);
    }
  };

  const handleStartEditHistoryNote = (h) => {
    setEditingHistoryId(h.id);
    setEditHistoryNoteText(h.notes || '');
  };

  const handleSaveHistoryNote = async (historyId) => {
    if (!historyId) return;
    setSavingHistoryNote(true);
    setError('');
    try {
      const trimmedNote = (editHistoryNoteText || '').trim();
      await api.updateSalesStageHistoryNote(lead.id, historyId, trimmedNote);
      setEditingHistoryId(null);
      setEditHistoryNoteText('');
      fetchLeadDetails();
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingHistoryNote(false);
    }
  };

  const fetchDailyLogs = async () => {
    try {
      const logs = await api.getSalesDailyLogs(leadId);
      setDailyLogs(logs);
    } catch (err) {
      console.error('Failed to fetch daily logs:', err);
    }
  };

  if (!isOpen) return null;

  // ── Stage Transition Handler ──
  const handleStageMove = async () => {
    if (!targetStage) return;
    if (!stageNotes.trim()) {
      setError('Stage move notes are required to change stage');
      return;
    }
    setMovingStage(true);
    setError('');
    try {
      await api.updateSalesLeadStage(lead.id, targetStage, stageNotes.trim());
      setStageNotes('');
      fetchLeadDetails();
      window.dispatchEvent(new CustomEvent('sales-updated'));
      if (onUpdated) onUpdated();
    } catch (err) {
      setError(err.message);
    } finally {
      setMovingStage(false);
    }
  };

  // ── Contact Handlers ──
  const handleSaveContact = async (e) => {
    e.preventDefault();
    if (!contactForm.contact_name.trim()) return;
    try {
      if (editingContact) {
        await api.updateSalesLeadContact(lead.id, editingContact.id, contactForm);
      } else {
        await api.createSalesLeadContact(lead.id, contactForm);
      }
      setShowContactForm(false);
      setEditingContact(null);
      setContactForm({ contact_name: '', contact_role: '', contact_email: '', contact_phone: '', company_name: '', is_leverage: false, notes: '' });
      fetchLeadDetails();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleDeleteContact = async (cid) => {
    try {
      await api.deleteSalesLeadContact(lead.id, cid);
      fetchLeadDetails();
    } catch (err) {
      setError(err.message);
    }
  };

  // ── Daily Log Handlers ──
  const handleSaveDailyLog = async (e) => {
    e.preventDefault();
    if (!logContent.trim()) return;
    try {
      await api.saveSalesDailyLog(lead.id, logDate, logContent.trim());
      setLogContent('');
      fetchDailyLogs();
      window.dispatchEvent(new CustomEvent('sales-updated'));
    } catch (err) {
      setError(err.message);
    }
  };

  const handleAddLogComment = async (logId) => {
    const text = commentText[logId];
    if (!text || !text.trim()) return;
    try {
      await api.addSalesDailyLogComment(lead.id, logId, text.trim());
      setCommentText({ ...commentText, [logId]: '' });
      fetchDailyLogs();
      window.dispatchEvent(new CustomEvent('sales-updated'));
    } catch (err) {
      setError(err.message);
    }
  };

  // ── Activity Handlers ──
  const handleEditActivity = (act) => {
    setEditingActivityId(act.id);
    setActivityForm({
      activity_type: act.activity_type || 'call',
      negative_reason: act.negative_reason || '',
      title: act.title || '',
      description: act.description || '',
      probability_change: act.probability_change || 0,
      activity_date: act.activity_date || (act.created_at ? act.created_at.split('T')[0] : new Date().toISOString().split('T')[0])
    });
    setShowActivityForm(true);
  };

  const handleSaveActivity = async (e) => {
    e.preventDefault();
    if (!activityForm.description.trim()) return;
    try {
      if (editingActivityId) {
        await api.updateSalesActivity(lead.id, editingActivityId, activityForm);
      } else {
        await api.createSalesActivity(lead.id, activityForm);
      }
      setShowActivityForm(false);
      setEditingActivityId(null);
      setActivityForm({ activity_type: 'call', negative_reason: '', title: '', description: '', probability_change: 0, activity_date: new Date().toISOString().split('T')[0] });
      fetchLeadDetails();
      window.dispatchEvent(new CustomEvent('sales-updated'));
      if (onUpdated) onUpdated();
    } catch (err) {
      setError(err.message);
    }
  };

  let skippedList = [];
  try {
    skippedList = typeof lead?.skipped_stages === 'string'
      ? JSON.parse(lead.skipped_stages || '[]')
      : (lead?.skipped_stages || []);
  } catch (e) {
    skippedList = [];
  }

  const activeStages = lead?.category === 'billing_lakshya'
    ? BILLING_STAGES
    : lead?.category === 'collection_lakshya'
    ? COLLECTION_STAGES
    : ORDER_STAGES;

  const currentIdx = activeStages.indexOf(lead?.current_stage || activeStages[0]);

  const formatCurrency = (val) => {
    if (!val || isNaN(val)) return '₹0';
    if (val >= 10000000) return `₹${(parseFloat(val) / 10000000).toFixed(2)} Cr`;
    if (val >= 100000) return `₹${(parseFloat(val) / 100000).toFixed(2)} Lakh`;
    return `₹${parseFloat(val).toLocaleString('en-IN')}`;
  };

  let addCustCount = 0;
  try {
    const extra = typeof lead?.additional_customers === 'string'
      ? JSON.parse(lead.additional_customers || '[]')
      : (lead?.additional_customers || []);
    addCustCount = Array.isArray(extra) ? extra.length : 0;
  } catch (e) {
    addCustCount = 0;
  }

  let addConsCount = 0;
  try {
    const extra = typeof lead?.additional_consultants === 'string'
      ? JSON.parse(lead.additional_consultants || '[]')
      : (lead?.additional_consultants || []);
    addConsCount = Array.isArray(extra) ? extra.length : 0;
  } catch (e) {
    addConsCount = 0;
  }

  const primaryCustCount = (lead?.client_name || lead?.client_company) ? 1 : 0;
  const primaryConsCount = (lead?.consultant_name || lead?.consultant_firm) ? 1 : 0;
  const managedContactsCount = lead?.contacts?.length || 0;

  const totalContactsCount = primaryCustCount + addCustCount + primaryConsCount + addConsCount + managedContactsCount;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-gray-900/30 backdrop-blur-sm" onClick={onClose}>
      <div className="bg-white border border-gray-200 rounded-2xl shadow-xl w-full max-w-4xl max-h-[90vh] overflow-hidden flex flex-col" onClick={(e) => e.stopPropagation()}>

        {/* Clean Light Modal Header (Matching TaskDetailModal) */}
        <div className="flex items-start justify-between p-5 border-b border-gray-100">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap mb-1">
              <span className="text-xs font-semibold px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                {STAGE_LABELS[lead?.current_stage] || lead?.current_stage} ({lead?.probability_pct || 0}%)
              </span>
              {(lead?.category === 'lakshya' || lead?.category === 'order_lakshya') ? (
                <span className="text-xs font-semibold px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 flex items-center gap-1">
                  <Tag className="w-3 h-3 text-emerald-600" />
                  Order Lakshya (Hot Prospect)
                </span>
              ) : (
                <span className="text-xs font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                  General Inquiry
                </span>
              )}

              {canEdit && ['admin', 'sales_manager'].includes(user?.role) && (
                lead?.category === 'general' ? (
                  <button
                    onClick={async () => {
                      if (window.confirm(`Promote "${lead.title}" to Order Lakshya (Hot Prospect)?`)) {
                        try {
                          await api.updateSalesLead(lead.id, { category: 'lakshya' });
                          window.dispatchEvent(new CustomEvent('sales-updated'));
                          fetchLeadDetails();
                          if (onUpdated) onUpdated();
                        } catch (err) {
                          alert(err.message || 'Failed to update category');
                        }
                      }
                    }}
                    className="text-xs font-bold px-2.5 py-0.5 rounded bg-amber-500 hover:bg-amber-600 text-white transition-colors flex items-center gap-1 shadow-xs ml-1 cursor-pointer"
                    title="Move to Order Lakshya (Hot Prospect Board)"
                  >
                    🔥 Move to Order Lakshya
                  </button>
                ) : (
                  <button
                    onClick={async () => {
                      if (window.confirm(`Move "${lead.title}" back to General Inquiries?`)) {
                        try {
                          await api.updateSalesLead(lead.id, { category: 'general' });
                          window.dispatchEvent(new CustomEvent('sales-updated'));
                          fetchLeadDetails();
                          if (onUpdated) onUpdated();
                        } catch (err) {
                          alert(err.message || 'Failed to update category');
                        }
                      }
                    }}
                    className="text-xs font-medium px-2 py-0.5 rounded bg-gray-100 hover:bg-gray-200 text-gray-600 transition-colors flex items-center gap-1 ml-1 cursor-pointer"
                    title="Move back to General Inquiries"
                  >
                    Move to General
                  </button>
                )
              )}
              {lead?.region && (
                <span className="text-xs text-gray-500 flex items-center gap-1">
                  <MapPin className="w-3 h-3 text-gray-400" />
                  {lead.city ? `${lead.city}, ` : ''}{lead.region.replace('_', ' ')}
                </span>
              )}
            </div>

            <h2 className="font-semibold text-lg text-gray-900 truncate">{lead?.title || 'Sales Lead Details'}</h2>

            <div className="text-xs text-gray-500 mt-1 flex items-center gap-3 flex-wrap">
              <span>Assigned Sales Person: <strong className="text-gray-900 font-semibold">{lead?.assignee_name || 'Unassigned'}</strong></span>
              <span>Lead Value: <strong className="text-amber-700 font-bold">{formatCurrency(lead?.lead_value)}</strong></span>
              {(lead?.client_company || lead?.client_name) && (
                <span>Customer: <strong className="text-gray-900 font-semibold">{lead.client_company || lead.client_name}{lead.client_name && lead.client_company ? ` (${lead.client_name})` : ''}</strong></span>
              )}
              {lead?.consultant_name && <span>Consultant: <strong className="text-gray-800">{lead.consultant_name}</strong></span>}
            </div>
          </div>

          <button onClick={onClose} className="p-1 hover:bg-gray-100 rounded transition-colors shrink-0 ml-3">
            <X className="w-5 h-5 text-gray-400" />
          </button>
        </div>

        {error && (
          <div className="mx-5 mt-4 flex items-center gap-2 text-red-600 text-sm bg-red-50 border border-red-200 rounded-xl px-3 py-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {error}
          </div>
        )}

        {!canEdit && (
          <div className="mx-5 mt-3 flex items-center gap-2 text-amber-900 text-xs bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 font-medium">
            <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
            <span>
              <strong>Read-Only Observer Mode:</strong> You can view lead information and progress. Editing stages, strategy, contacts, and issues is restricted to the Sales Team.
            </span>
          </div>
        )}

        {loading ? (
          <div className="p-12 text-center text-gray-500">
            <div className="w-8 h-8 border-2 border-amber-600 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
            Loading lead details...
          </div>
        ) : (
          <>
            {/* Clean Tabs Navigation Bar (Matching TaskDetailModal) */}
            <div className="flex border-b border-gray-100 bg-white px-5 gap-1 overflow-x-auto shrink-0 sticky top-0 z-10">
              <button
                onClick={() => setActiveTab('pipeline')}
                className={`py-3 px-4 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 whitespace-nowrap ${activeTab === 'pipeline' ? 'border-amber-600 text-amber-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
              >
                <TrendingUp className="w-4 h-4" />
                Pipeline Progress
              </button>
              <button
                onClick={() => setActiveTab('contacts')}
                className={`py-3 px-4 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 whitespace-nowrap ${activeTab === 'contacts' ? 'border-amber-600 text-amber-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
              >
                <Users className="w-4 h-4" />
                Client Contacts ({totalContactsCount})
              </button>
              <button
                onClick={() => setActiveTab('timeline')}
                className={`py-3 px-4 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 whitespace-nowrap ${activeTab === 'timeline' ? 'border-amber-600 text-amber-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
              >
                <Activity className="w-4 h-4" />
                Timeline / Activities ({lead.activities?.length || 0})
              </button>
              <button
                onClick={() => setActiveTab('strategy_problems')}
                className={`py-3 px-4 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 whitespace-nowrap ${['strategy_problems', 'strategy', 'problems'].includes(activeTab) ? 'border-amber-600 text-amber-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
              >
                <Compass className="w-4 h-4" />
                Strategy, Problem and Leverages ({problems.length})
              </button>
            </div>

            {/* Tab Body */}
            <div className="p-6 overflow-y-auto flex-1 space-y-6">

              {/* ── TAB 1: PIPELINE PROGRESS ── */}
              {activeTab === 'pipeline' && (
                <div className="space-y-6">
                  {/* Admin Order Confirmation Box */}
                  {canEdit && user?.role === 'admin' && lead?.category !== 'billing_lakshya' && lead?.category !== 'collection_lakshya' && (
                    <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center justify-between gap-4">
                      <div>
                        <h4 className="text-xs font-bold text-emerald-900 uppercase tracking-wider">Admin Order Confirmation</h4>
                        <p className="text-xs text-emerald-700 mt-0.5">Confirming this order will mark the deal won and automatically move the lead to Billing Lakshya.</p>
                      </div>
                      <button
                        onClick={async () => {
                          if (window.confirm(`Confirm order for "${lead.title}" and move to Billing Lakshya?`)) {
                            try {
                              await api.confirmSalesOrder(lead.id);
                              fetchLeadDetails();
                              window.dispatchEvent(new CustomEvent('sales-updated'));
                              if (onUpdated) onUpdated();
                            } catch (err) {
                              setError(err.message || 'Failed to confirm order');
                            }
                          }
                        }}
                        className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-lg shadow-xs flex items-center gap-1.5 transition-colors shrink-0"
                      >
                        <Check className="w-4 h-4" />
                        Confirm Order
                      </button>
                    </div>
                  )}

                  {/* Building Structure & Scale Configuration Card (Placed BEFORE 10-stage funnel status) */}
                  {lead?.building_nomenclature && (
                    <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-3 animate-in fade-in">
                      <div className="flex items-center justify-between border-b border-slate-200 pb-2 flex-wrap gap-2">
                        <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                          <span className="text-sm">🏢</span>
                          Building Structure & Scale Configuration
                        </h4>
                        <span className="text-xs font-mono font-bold bg-amber-100 text-amber-900 border border-amber-300 px-2.5 py-0.5 rounded-md">
                          {lead.building_nomenclature}
                        </span>
                      </div>

                      {/* Structured Breakdown */}
                      {(() => {
                        let bSpecs = {};
                        try { bSpecs = typeof lead.building_specs === 'string' ? JSON.parse(lead.building_specs) : (lead.building_specs || {}); } catch (e) {}
                        if (!bSpecs) return null;

                        const sType = bSpecs.structure_type || 'T';
                        const sLabel = sType === 'Blk' ? 'Blocks' : sType === 'W' ? 'Wings' : sType === 'Bldg' ? 'Buildings' : sType === 'Z' ? 'Zones' : 'Towers';
                        const sSingular = sType === 'Blk' ? 'Block' : sType === 'W' ? 'Wing' : sType === 'Bldg' ? 'Building' : sType === 'Z' ? 'Zone' : 'Tower';

                        return (
                          <div className="space-y-3">
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs pt-1">
                              {bSpecs.towers_count > 0 ? (
                                <div className="bg-white p-3 rounded-xl border border-slate-200">
                                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">{sLabel} & Floor Breakdown</span>
                                  <strong className="text-slate-900 text-sm block mb-1">{bSpecs.towers_count} {sLabel}</strong>
                                  {Array.isArray(bSpecs.tower_details) && bSpecs.tower_details.length > 0 && (
                                    <div className="space-y-1 border-t border-slate-100 pt-1.5 text-[11px] text-slate-600">
                                      {bSpecs.tower_details.map((t, idx) => (
                                        <div key={idx} className="flex items-center justify-between">
                                          <span>{sSingular} {idx + 1}:</span>
                                          <strong className="text-slate-800">{t.floors ? `${t.floors} Floors` : ''} {t.units ? `(${t.units} flats/fl)` : ''}</strong>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              ) : (bSpecs.general_floors || bSpecs.general_units) ? (
                                <div className="bg-white p-3 rounded-xl border border-slate-200">
                                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Building Floors & Scale</span>
                                  <strong className="text-slate-900 text-sm block">
                                    {bSpecs.general_floors ? `${bSpecs.general_floors} Floors` : ''}
                                    {bSpecs.general_floors && bSpecs.general_units ? ' • ' : ''}
                                    {bSpecs.general_units ? `${bSpecs.general_units} Units/Fl` : ''}
                                  </strong>
                                </div>
                              ) : null}

                              {(bSpecs.basements_count > 0 || bSpecs.has_ground) && (
                                <div className="bg-white p-3 rounded-xl border border-slate-200">
                                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Basements & Levels</span>
                                  <strong className="text-slate-900 text-sm block">
                                    {bSpecs.basements_count ? `${bSpecs.basements_count} Basements` : ''}
                                    {bSpecs.basements_count && bSpecs.has_ground ? ' + ' : ''}
                                    {bSpecs.has_ground ? 'Ground Floor (G)' : ''}
                                  </strong>
                                </div>
                              )}

                              {bSpecs.amenities && (
                                <div className="bg-white p-3 rounded-xl border border-slate-200">
                                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Amenities & Extra Structures</span>
                                  <strong className="text-amber-800 text-xs block">{bSpecs.amenities}</strong>
                                </div>
                              )}
                            </div>

                            {bSpecs.building_notes && (
                              <div className="bg-amber-50/70 p-3 rounded-xl border border-amber-200/80 text-xs text-amber-950">
                                <span className="text-[10px] font-bold text-amber-900 uppercase tracking-wider block mb-1">📝 Extra Building / Structure Notes</span>
                                <p className="whitespace-pre-wrap leading-relaxed">{bSpecs.building_notes}</p>
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  )}

                  {/* Clean Stage Funnel Progress Grid */}
                  <div>
                    <h3 className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-3">
                      {lead.category === 'billing_lakshya' ? 'Billing Process Stages' : lead.category === 'collection_lakshya' ? 'Collection Process Stages' : `${activeStages.length}-Stage Funnel Status`}
                    </h3>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      {activeStages.map((stageKey, idx) => {
                        const isCurrent = stageKey === lead.current_stage;
                        const isCompleted = idx < currentIdx;
                        const isSkipped = skippedList.includes(stageKey);

                        let bgClass = 'bg-gray-50 text-gray-400 border-gray-200';
                        if (isCurrent) bgClass = 'bg-amber-600 text-white font-bold border-amber-700 shadow-xs';
                        else if (isSkipped) bgClass = 'bg-red-50 text-red-700 border-red-200 font-semibold';
                        else if (isCompleted) bgClass = 'bg-emerald-50 text-emerald-800 border-emerald-300 font-semibold shadow-2xs';

                        return (
                          <div
                            key={stageKey}
                            onClick={canEdit ? () => setTargetStage(stageKey) : undefined}
                            className={`p-2.5 rounded-xl border text-center text-xs transition-all ${canEdit ? 'cursor-pointer hover:border-amber-400' : 'cursor-default'} ${bgClass} ${targetStage === stageKey && !isCurrent ? 'ring-2 ring-amber-400' : ''}`}
                          >
                            <div className="text-[10px] opacity-75 uppercase font-medium">{idx + 1}. Stage</div>
                            <div className="font-semibold truncate">{STAGE_LABELS[stageKey]}</div>
                            {isSkipped ? (
                              <div className="text-[9px] font-bold text-red-600 uppercase mt-0.5 flex items-center justify-center gap-0.5">
                                <ShieldAlert className="w-2.5 h-2.5" /> Skipped
                              </div>
                            ) : isCompleted ? (
                              <div className="text-[9px] font-bold text-emerald-700 uppercase mt-0.5 flex items-center justify-center gap-0.5">
                                <Check className="w-2.5 h-2.5 text-emerald-700" /> Confirmed
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Clean Update Stage Box */}
                  {canEdit && (
                    <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
                      <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider">Update Pipeline Stage</h4>
                      <div className="flex flex-col sm:flex-row gap-3 items-end">
                        <div className="flex-1 w-full">
                          <label className="text-[11px] text-slate-600 font-medium block mb-1">New Pipeline Stage</label>
                          <select
                            value={targetStage}
                            onChange={(e) => setTargetStage(e.target.value)}
                            className="input-field bg-white"
                          >
                            {activeStages.map(s => (
                              <option key={s} value={s}>{STAGE_LABELS[s]}</option>
                            ))}
                          </select>
                        </div>
                        <div className="flex-[2] w-full">
                          <label className="text-[11px] text-slate-700 font-semibold block mb-1">
                            Stage Move Notes <span className="text-red-500">*</span>
                          </label>
                          <input
                            type="text"
                            value={stageNotes}
                            onChange={(e) => setStageNotes(e.target.value)}
                            placeholder="e.g. Client agreed to presentation date... (Required)"
                            className="input-field bg-white"
                            required
                          />
                        </div>
                        <button
                          onClick={handleStageMove}
                          disabled={movingStage || !stageNotes.trim()}
                          className="btn-amber text-xs py-2 px-4 whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {movingStage ? 'Updating...' : 'Change Stage'}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Strategy display (view only in Pipeline) */}
                  <div className="p-4 bg-gradient-to-r from-amber-500/10 via-amber-500/5 to-white border border-amber-200 rounded-2xl space-y-2.5">
                    <div className="flex items-center gap-2">
                      <Compass className="w-4 h-4 text-amber-600" />
                      <h4 className="text-xs font-bold text-amber-950 uppercase tracking-wider">
                        Strategy For This Project
                      </h4>
                    </div>

                    {lead?.strategy && lead.strategy.trim() ? (
                      <div className="text-slate-800 whitespace-pre-wrap leading-relaxed text-xs p-3.5 bg-white rounded-xl border border-amber-200/60 font-medium">
                        {lead.strategy}
                      </div>
                    ) : (
                      <div className="p-3 bg-white/70 rounded-xl border border-amber-100 text-xs text-slate-500 italic">
                        No project strategy has been documented yet.
                      </div>
                    )}
                  </div>

                  {/* Audit History of Stage Transitions */}
                  <div>
                    <h3 className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-3">Audit History of Stage Transitions</h3>
                    {(() => {
                      const visibleHistory = (lead.history || []).filter(h => h.notes && h.notes.trim() !== '');
                      if (visibleHistory.length === 0) {
                        return <p className="text-xs text-gray-400 italic">No transition history recorded yet.</p>;
                      }
                      return (
                        <div className="relative border-l-2 border-gray-200 ml-3 space-y-4 pl-4">
                          {visibleHistory.map((h, i) => (
                            <div
                              key={h.id || i}
                              id={h.id ? `sales-item-stage-${h.id}` : undefined}
                              className={`relative text-xs space-y-1 rounded-lg transition-all ${highlightedItemKey === `stage-${h.id}` ? 'ring-2 ring-amber-400 bg-amber-50/70 p-2 -ml-2' : ''}`}
                            >
                              <div className="absolute -left-[23px] top-0.5 w-3 h-3 rounded-full bg-amber-500 border-2 border-white" />
                              <div className="flex items-center justify-between">
                                <div className="font-semibold text-gray-900 flex items-center gap-1.5 flex-wrap">
                                  <span>{h.from_stage ? `${STAGE_LABELS[h.from_stage] || h.from_stage} ➔ ` : ''}{STAGE_LABELS[h.to_stage] || h.to_stage}</span>
                                  {h.was_skipped && (
                                    <span className="text-[10px] text-red-600 bg-red-50 border border-red-200 px-1.5 py-0.5 rounded font-bold">
                                      🔴 Skipped Step
                                    </span>
                                  )}
                                </div>
                                {canEdit && (
                                  <button
                                    onClick={() => handleStartEditHistoryNote(h)}
                                    className="text-amber-700 hover:text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-200/80 px-2 py-0.5 rounded transition-colors flex items-center gap-1 text-[11px] font-semibold shrink-0"
                                  >
                                    <Edit3 className="w-3 h-3" /> Edit Note
                                  </button>
                                )}
                              </div>
                              <div className="text-[11px] text-gray-500">
                                By <strong>{h.changed_by_name || 'System'}</strong> on {new Date(h.created_at).toLocaleString()}
                              </div>

                              {editingHistoryId === h.id ? (
                                <div className="mt-2 p-3 bg-amber-50/50 border border-amber-200 rounded-xl space-y-2 animate-in fade-in">
                                  <label className="text-[11px] font-semibold text-amber-900 block">Edit Stage Move Note:</label>
                                  <textarea
                                    value={editHistoryNoteText}
                                    onChange={(e) => setEditHistoryNoteText(e.target.value)}
                                    placeholder="Enter updated stage move notes (clear text to remove note)..."
                                    className="input-field text-xs bg-white min-h-[65px] focus:ring-amber-500"
                                  />
                                  <div className="flex items-center justify-end gap-2 pt-1">
                                    <button
                                      type="button"
                                      onClick={() => setEditingHistoryId(null)}
                                      className="btn-primary text-xs py-1 px-3"
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleSaveHistoryNote(h.id)}
                                      disabled={savingHistoryNote}
                                      className="btn-amber text-xs py-1 px-3 flex items-center gap-1 disabled:opacity-50"
                                    >
                                      {savingHistoryNote ? 'Saving...' : 'Save Note'}
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                h.notes ? (
                                  <p className="text-gray-700 bg-gray-50 p-2.5 rounded-lg italic border border-gray-100 text-xs whitespace-pre-wrap leading-relaxed">
                                    "{h.notes}"
                                  </p>
                                ) : (
                                  <p className="text-gray-400 italic text-[11px]">No notes added.</p>
                                )
                              )}
                            </div>
                          ))}
                        </div>
                      );
                    })()}
                  </div>
                </div>
              )}

              {/* ── TAB 2: CONTACTS ── */}
              {activeTab === 'contacts' && (
                <div className="space-y-6">
                  {/* Customer / Client Overview Card with Leverage Options */}
                  {(lead.client_name || lead.client_company || lead.consultant_name || lead.additional_customers || lead.additional_consultants) && (
                    <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                          <Building className="w-4 h-4 text-slate-600" />
                          Key Client & Consultant Overview
                        </h4>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                        {(lead.client_name || lead.client_company || lead.additional_customers) && (
                          <div className="space-y-2 bg-white p-3.5 rounded-xl border border-slate-200 shadow-2xs">
                            <div className="font-semibold text-slate-900 text-xs flex items-center justify-between border-b border-slate-100 pb-2">
                              <span className="flex items-center gap-1 font-bold text-slate-900">🏢 Primary Customer Contact</span>
                              {Boolean(lead.client_is_leverage) && (
                                <span className="text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300 px-2 py-0.5 rounded flex items-center gap-1">
                                  <Star className="w-3 h-3 fill-amber-500 text-amber-500" /> Leverage Contact
                                </span>
                              )}
                            </div>
                            {lead.client_company && <div className="text-slate-800 font-semibold">Firm: {lead.client_company}</div>}
                            {lead.client_name && <div className="text-slate-700">Contact: {lead.client_name} {lead.client_designation ? `(${lead.client_designation})` : ''}</div>}
                            {lead.client_email && <div className="text-slate-600 flex items-center gap-1"><Mail className="w-3 h-3 text-slate-400" /> {lead.client_email}</div>}
                            {lead.client_phone && <div className="text-slate-600 flex items-center gap-1"><Phone className="w-3 h-3 text-slate-400" /> {lead.client_phone}</div>}

                            {/* Additional Customer Contacts */}
                            {(() => {
                              let extra = [];
                              try { extra = typeof lead.additional_customers === 'string' ? JSON.parse(lead.additional_customers) : (lead.additional_customers || []); } catch (e) {}
                              if (!extra.length) return null;
                              return (
                                <div className="pt-2.5 border-t border-slate-100 space-y-2 mt-2">
                                  <div className="text-[10px] font-bold text-amber-900 uppercase tracking-wider">Additional Customer Contacts ({extra.length})</div>
                                  {extra.map((c, i) => (
                                    <div key={i} className="p-2 bg-slate-50 rounded-lg text-[11px] space-y-1 border border-slate-100">
                                      {c.client_name && (
                                        <div className="font-semibold text-slate-800 flex items-center justify-between">
                                          <span>{c.client_name} {c.client_designation ? `(${c.client_designation})` : ''}</span>
                                          {Boolean(c.is_leverage) && (
                                            <span className="text-[9px] font-semibold text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                                              ⭐ Leverage
                                            </span>
                                          )}
                                        </div>
                                      )}
                                      {c.client_phone && <div className="text-slate-600 flex items-center gap-1"><Phone className="w-2.5 h-2.5 text-slate-400" /> {c.client_phone}</div>}
                                      {c.client_email && <div className="text-slate-600 flex items-center gap-1"><Mail className="w-2.5 h-2.5 text-slate-400" /> {c.client_email}</div>}
                                    </div>
                                  ))}
                                </div>
                              );
                            })()}
                          </div>
                        )}

                        {(lead.consultant_name || lead.additional_consultants) && (
                          <div className="space-y-2 bg-white p-3.5 rounded-xl border border-slate-200 shadow-2xs">
                            <div className="font-semibold text-slate-900 text-xs flex items-center justify-between border-b border-slate-100 pb-2">
                              <span className="flex items-center gap-1 font-bold text-slate-900">👔 Primary Consultant Contact</span>
                              {Boolean(lead.consultant_is_leverage) && (
                                <span className="text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300 px-2 py-0.5 rounded flex items-center gap-1">
                                  <Star className="w-3 h-3 fill-amber-500 text-amber-500" /> Leverage Contact
                                </span>
                              )}
                            </div>
                            {lead.consultant_name && <div className="text-slate-800 font-semibold">Name: {lead.consultant_name}</div>}
                            {lead.consultant_firm && <div className="text-slate-700">Firm: {lead.consultant_firm}</div>}
                            {lead.consultant_email && <div className="text-slate-600 flex items-center gap-1"><Mail className="w-3 h-3 text-slate-400" /> {lead.consultant_email}</div>}
                            {lead.consultant_phone && <div className="text-slate-600 flex items-center gap-1"><Phone className="w-3 h-3 text-slate-400" /> {lead.consultant_phone}</div>}

                            {/* Additional Consultant Contacts */}
                            {(() => {
                              let extra = [];
                              try { extra = typeof lead.additional_consultants === 'string' ? JSON.parse(lead.additional_consultants) : (lead.additional_consultants || []); } catch (e) {}
                              if (!extra.length) return null;
                              return (
                                <div className="pt-2.5 border-t border-slate-100 space-y-2 mt-2">
                                  <div className="text-[10px] font-bold text-amber-900 uppercase tracking-wider">Additional Consultant Contacts ({extra.length})</div>
                                  {extra.map((c, i) => (
                                    <div key={i} className="p-2 bg-slate-50 rounded-lg text-[11px] space-y-1 border border-slate-100">
                                      {c.consultant_name && (
                                        <div className="font-semibold text-slate-800 flex items-center justify-between">
                                          <span>{c.consultant_name} {c.consultant_firm ? `(${c.consultant_firm})` : ''}</span>
                                          {Boolean(c.is_leverage) && (
                                            <span className="text-[9px] font-semibold text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                                              ⭐ Leverage
                                            </span>
                                          )}
                                        </div>
                                      )}
                                      {c.consultant_phone && <div className="text-slate-600 flex items-center gap-1"><Phone className="w-2.5 h-2.5 text-slate-400" /> {c.consultant_phone}</div>}
                                      {c.consultant_email && <div className="text-slate-600 flex items-center gap-1"><Mail className="w-2.5 h-2.5 text-slate-400" /> {c.consultant_email}</div>}
                                    </div>
                                  ))}
                                </div>
                              );
                            })()}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="flex items-center justify-between pt-2">
                    <h3 className="text-xs font-bold text-gray-500 uppercase tracking-wider">All Managed Contacts</h3>
                    {canEdit && (
                      <button
                        onClick={() => { setShowContactForm(!showContactForm); setEditingContact(null); }}
                        className="btn-amber text-xs px-3 py-1.5 flex items-center gap-1"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add Contact
                      </button>
                    )}
                  </div>

                  {/* Add / Edit Contact Form */}
                  {canEdit && showContactForm && (
                    <form onSubmit={handleSaveContact} className="p-4 bg-gray-50 border border-gray-200 rounded-xl space-y-3 animate-in fade-in">
                      <h4 className="text-xs font-semibold text-gray-900">{editingContact ? 'Edit Contact' : 'New Contact Person'}</h4>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="text-[11px] text-gray-600 block mb-1">Contact Name *</label>
                          <input
                            type="text"
                            value={contactForm.contact_name}
                            onChange={(e) => setContactForm({ ...contactForm, contact_name: e.target.value })}
                            placeholder="Full Name"
                            className="input-field bg-white text-xs"
                            required
                          />
                        </div>
                        <div>
                          <label className="text-[11px] text-gray-600 block mb-1">Role / Designation</label>
                          <select
                            value={contactForm.contact_role}
                            onChange={(e) => setContactForm({ ...contactForm, contact_role: e.target.value })}
                            className="input-field bg-white text-xs"
                          >
                            <option value="">-- Select Role --</option>
                            {CONTACT_ROLES.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
                          </select>
                        </div>
                        <div>
                          <label className="text-[11px] text-gray-600 block mb-1">Company / Firm Name</label>
                          <input
                            type="text"
                            value={contactForm.company_name}
                            onChange={(e) => setContactForm({ ...contactForm, company_name: e.target.value })}
                            placeholder="Company Name"
                            className="input-field bg-white text-xs"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="text-[11px] text-gray-600 block mb-1">Email</label>
                          <input
                            type="email"
                            value={contactForm.contact_email}
                            onChange={(e) => setContactForm({ ...contactForm, contact_email: e.target.value })}
                            placeholder="contact@client.com"
                            className="input-field bg-white text-xs"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] text-gray-600 block mb-1">Phone</label>
                          <input
                            type="text"
                            value={contactForm.contact_phone}
                            onChange={(e) => setContactForm({ ...contactForm, contact_phone: e.target.value })}
                            placeholder="+91-9876543210"
                            className="input-field bg-white text-xs"
                          />
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <label className="flex items-center gap-2 cursor-pointer text-xs text-amber-900 font-medium">
                          <input
                            type="checkbox"
                            checked={contactForm.is_leverage}
                            onChange={(e) => setContactForm({ ...contactForm, is_leverage: e.target.checked })}
                            className="w-4 h-4 text-amber-600 rounded focus:ring-amber-500"
                          />
                          <span>⭐ Leverage Person for Us (Internal Champion)</span>
                        </label>
                      </div>

                      <div className="flex justify-end gap-2 pt-2">
                        <button type="button" onClick={() => setShowContactForm(false)} className="btn-primary text-xs">Cancel</button>
                        <button type="submit" className="btn-amber text-xs">Save Contact</button>
                      </div>
                    </form>
                  )}

                  {/* Contacts List */}
                  {lead.contacts?.length === 0 ? (
                    <p className="text-xs text-gray-400 italic p-4 text-center border border-dashed rounded-xl">No contact persons added yet.</p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {lead.contacts?.map(c => (
                        <div key={c.id} className="p-3.5 border border-gray-200 rounded-xl bg-white space-y-2 relative group hover:border-amber-400">
                          <div className="flex items-start justify-between">
                            <div>
                              <h4 className="font-semibold text-sm text-gray-900 flex items-center gap-1.5">
                                {c.contact_name}
                                {c.is_leverage && (
                                  <span className="text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300 px-1.5 py-0.5 rounded flex items-center gap-0.5">
                                    <Star className="w-2.5 h-2.5 fill-amber-500" /> Leverage
                                  </span>
                                )}
                              </h4>
                              {c.contact_role && (
                                <span className="text-xs text-amber-800 font-medium">{CONTACT_ROLES.find(r => r.value === c.contact_role)?.label || c.contact_role}</span>
                              )}
                            </div>

                            {canEdit && (
                              <button
                                onClick={() => handleDeleteContact(c.id)}
                                className="text-gray-300 hover:text-red-500 transition-colors p-1"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>

                          <div className="text-xs text-gray-600 space-y-1">
                            {c.company_name && <div className="flex items-center gap-1"><Building className="w-3 h-3 text-gray-400" /> {c.company_name}</div>}
                            {c.contact_email && <div className="flex items-center gap-1"><Mail className="w-3 h-3 text-gray-400" /> {c.contact_email}</div>}
                            {c.contact_phone && <div className="flex items-center gap-1"><Phone className="w-3 h-3 text-gray-400" /> {c.contact_phone}</div>}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}



              {/* ── TAB 4: TIMELINE / ACTIVITIES ── */}
              {activeTab === 'timeline' && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold text-gray-500 uppercase tracking-wider">Activities & Event Timeline</h3>
                    {canEdit && (
                      <button
                        onClick={() => {
                          setEditingActivityId(null);
                          setActivityForm({ activity_type: 'call', negative_reason: '', title: '', description: '', probability_change: 0, activity_date: new Date().toISOString().split('T')[0] });
                          setShowActivityForm(!showActivityForm);
                        }}
                        className="btn-amber text-xs px-3 py-1.5 flex items-center gap-1"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Log Activity / Event
                      </button>
                    )}
                  </div>

                  {/* Log Activity Form */}
                  {canEdit && showActivityForm && (
                    <form onSubmit={handleSaveActivity} className="p-4 bg-gray-50 border border-gray-200 rounded-xl space-y-3 animate-in fade-in">
                      <h4 className="text-xs font-semibold text-gray-900">{editingActivityId ? 'Edit Logged Activity / Event' : 'Log Activity or Probability Event'}</h4>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="text-[11px] text-gray-600 block mb-1">Activity Type *</label>
                          <select
                            value={activityForm.activity_type}
                            onChange={(e) => setActivityForm({ ...activityForm, activity_type: e.target.value })}
                            className="input-field bg-white text-xs"
                          >
                            {ACTIVITY_TYPES.map(a => <option key={a.value} value={a.value}>{a.label}</option>)}
                          </select>
                        </div>

                        {activityForm.activity_type === 'negative_event' && (
                          <div>
                            <label className="text-[11px] text-red-600 font-semibold block mb-1">Negative Reason *</label>
                            <select
                              value={activityForm.negative_reason}
                              onChange={(e) => setActivityForm({ ...activityForm, negative_reason: e.target.value })}
                              className="input-field bg-white text-xs text-red-700 font-medium"
                            >
                              <option value="">-- Select Reason --</option>
                              {NEGATIVE_REASONS.map(nr => <option key={nr.value} value={nr.value}>{nr.label}</option>)}
                            </select>
                          </div>
                        )}

                        <div>
                          <label className="text-[11px] text-gray-600 block mb-1">Probability Change (% Impact)</label>
                          <input
                            type="number"
                            value={activityForm.probability_change}
                            onChange={(e) => setActivityForm({ ...activityForm, probability_change: parseInt(e.target.value, 10) || 0 })}
                            placeholder="e.g. +10 or -15"
                            className="input-field bg-white text-xs"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] text-gray-600 block mb-1">Activity Date</label>
                          <input
                            type="date"
                            value={activityForm.activity_date}
                            onChange={(e) => setActivityForm({ ...activityForm, activity_date: e.target.value })}
                            className="input-field bg-white text-xs"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="text-[11px] text-gray-600 block mb-1">Description *</label>
                        <textarea
                          value={activityForm.description}
                          onChange={(e) => setActivityForm({ ...activityForm, description: e.target.value })}
                          placeholder="Provide details about the call, meeting, or event..."
                          className="input-field bg-white text-xs min-h-[60px]"
                          required
                        />
                      </div>

                      <div className="flex justify-end gap-2 pt-2">
                        <button type="button" onClick={() => { setShowActivityForm(false); setEditingActivityId(null); }} className="btn-primary text-xs">Cancel</button>
                        <button type="submit" className="btn-amber text-xs">{editingActivityId ? 'Update Activity' : 'Log Activity'}</button>
                      </div>
                    </form>
                  )}

                  {/* Activity Timeline List */}
                  {lead.activities?.length === 0 ? (
                    <p className="text-xs text-gray-400 italic p-4 text-center border border-dashed rounded-xl">No activities logged yet.</p>
                  ) : (
                    <div className="relative border-l-2 border-gray-200 ml-3 space-y-4 pl-4">
                      {lead.activities?.map(act => (
                        <div
                          key={act.id}
                          id={`sales-item-act-${act.id}`}
                          className={`relative text-xs space-y-1 rounded-lg transition-all ${highlightedItemKey === `act-${act.id}` ? 'ring-2 ring-amber-400 bg-amber-50/70 p-2 -ml-2' : ''}`}
                        >
                          <div className={`absolute -left-[23px] top-0.5 w-3 h-3 rounded-full border-2 border-white ${act.activity_type === 'negative_event' ? 'bg-red-500' : 'bg-amber-500'}`} />
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-semibold text-gray-900">
                                {ACTIVITY_TYPES.find(a => a.value === act.activity_type)?.label || act.activity_type}
                              </span>
                              {act.negative_reason && (
                                <span className="text-[10px] font-bold bg-red-100 text-red-700 px-1.5 py-0.5 rounded border border-red-200">
                                  {NEGATIVE_REASONS.find(nr => nr.value === act.negative_reason)?.label || act.negative_reason}
                                </span>
                              )}
                              {act.probability_change !== 0 && (
                                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${act.probability_change > 0 ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'}`}>
                                  {act.probability_change > 0 ? `+${act.probability_change}%` : `${act.probability_change}%`}
                                </span>
                              )}
                            </div>
                            {canEdit && (
                              <button
                                onClick={() => handleEditActivity(act)}
                                className="text-amber-700 hover:text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-200/80 px-2 py-0.5 rounded transition-colors flex items-center gap-1 text-[11px] font-semibold shrink-0"
                              >
                                <Edit3 className="w-3 h-3" /> Edit
                              </button>
                            )}
                          </div>
                          <p className="text-gray-700 whitespace-pre-wrap leading-relaxed mt-1">{act.description}</p>
                          <div className="text-[10px] text-gray-400">
                            Logged by {act.logged_by_name || 'System'} on {act.activity_date || new Date(act.created_at).toLocaleDateString()}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* ── COMBINED TAB: STRATEGY, PROBLEM AND LEVERAGES ── */}
              {['strategy_problems', 'strategy', 'problems'].includes(activeTab) && (
                <div className="space-y-8 animate-in fade-in">
                  {/* ── SECTION 1: STRATEGY FOR THIS PROJECT ── */}
                  <div className="space-y-5">
                    <div className="flex items-center justify-between p-4 bg-gradient-to-r from-amber-500/10 via-amber-500/5 to-transparent border border-amber-200/80 rounded-2xl">
                      <div className="flex items-center gap-2">
                        <Compass className="w-4 h-4 text-amber-600" />
                        <h3 className="text-sm font-bold text-amber-950">
                          Strategy For This Project
                        </h3>
                      </div>
                    </div>

                    {strategySaved && (
                      <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-xl flex items-center gap-2 font-medium">
                        <Check className="w-4 h-4 text-emerald-600" />
                        Project Strategy updated successfully!
                      </div>
                    )}

                    {/* Render Saved Strategy Card View when not editing */}
                    {!isEditingStrategy && lead?.strategy && lead.strategy.trim() ? (
                      <div className="p-5 bg-white border border-amber-200/80 rounded-2xl space-y-3 shadow-2xs relative">
                        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                          <div className="flex items-center gap-2">
                            <Compass className="w-4 h-4 text-amber-600" />
                            <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wider">Active Strategy Document</h4>
                          </div>
                          {canEdit && user?.role === 'admin' && (
                            <button
                              onClick={() => {
                                setStrategyText(lead.strategy);
                                setIsEditingStrategy(true);
                              }}
                              className="text-amber-700 hover:text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-200/80 px-2.5 py-1 rounded-lg transition-colors flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              Edit Strategy
                            </button>
                          )}
                        </div>
                        <div className="text-slate-800 whitespace-pre-wrap leading-relaxed text-xs p-3.5 bg-amber-50/20 rounded-xl border border-amber-100/60 font-medium">
                          {lead.strategy}
                        </div>
                      </div>
                    ) : isEditingStrategy ? (
                      <form onSubmit={handleSaveStrategy} className="space-y-4 p-4 bg-amber-50/20 border border-amber-200 rounded-2xl">
                        <div>
                          <div className="flex items-center justify-between mb-1.5">
                            <label className="text-xs font-semibold text-slate-700 uppercase tracking-wider block">
                              Edit Strategy & Master Plan Notes
                            </label>
                            {lead?.strategy && (
                              <button
                                type="button"
                                onClick={() => setIsEditingStrategy(false)}
                                className="text-xs text-slate-500 hover:text-slate-800 font-medium cursor-pointer"
                              >
                                Cancel
                              </button>
                            )}
                          </div>
                          <textarea
                            value={strategyText}
                            onChange={(e) => setStrategyText(e.target.value)}
                            placeholder="Write the master strategy for winning this project (e.g. key decision maker leverage, competitor positioning, target pricing, technical champion, timeline urgency)..."
                            className="input-field min-h-[180px] bg-white text-xs leading-relaxed p-3.5 focus:ring-2 focus:ring-amber-500/30"
                          />
                        </div>
                        <div className="flex items-center justify-end pt-1">
                          <div className="flex items-center gap-2">
                            {lead?.strategy && (
                              <button
                                type="button"
                                onClick={() => setIsEditingStrategy(false)}
                                className="btn-primary text-xs py-2 px-3 cursor-pointer"
                              >
                                Cancel
                              </button>
                            )}
                            <button
                              type="submit"
                              disabled={savingStrategy}
                              className="btn-amber text-xs py-2 px-4 flex items-center gap-2 font-semibold shadow-xs disabled:opacity-50 cursor-pointer"
                            >
                              {savingStrategy ? (
                                <div className="w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                              ) : (
                                <Check className="w-4 h-4" />
                              )}
                              {savingStrategy ? 'Saving Strategy...' : 'Save Strategy'}
                            </button>
                          </div>
                        </div>
                      </form>
                    ) : (
                      <div className="p-8 bg-white border border-slate-200 rounded-2xl text-center space-y-3">
                        <Compass className="w-8 h-8 text-slate-300 mx-auto" />
                        <p className="text-xs text-slate-500">No project strategy has been documented for this lead yet.</p>
                        {canEdit && user?.role === 'admin' && (
                          <button
                            onClick={() => {
                              setStrategyText('');
                              setIsEditingStrategy(true);
                            }}
                            className="btn-amber text-xs py-2 px-4 inline-flex items-center gap-1.5 font-semibold cursor-pointer"
                          >
                            <Plus className="w-4 h-4" />
                            Add Project Strategy
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Clean Divider between Strategy and Problems */}
                  <div className="relative py-2">
                    <div className="absolute inset-0 flex items-center">
                      <div className="w-full border-t border-gray-200" />
                    </div>
                    <div className="relative flex justify-center">
                      <span className="bg-white px-3 text-xs font-semibold text-gray-500 uppercase tracking-wider">
                        Problems, Blockers & Leverage Requests
                      </span>
                    </div>
                  </div>

                  {/* ── SECTION 2: PROBLEMS AND LEVERAGES ── */}
                  <div className="space-y-6">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-amber-50/40 p-4 rounded-2xl border border-amber-200/60">
                    <div>
                      <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4 text-amber-600" />
                        Project Blockers, Issues & Leverage Requests
                      </h3>
                      <p className="text-xs text-slate-600 mt-0.5">
                        Report project delays, bottlenecks, or ask for leverage support from management and team members.
                      </p>
                    </div>
                    {canEdit && (
                      <button
                        onClick={() => setShowProblemForm(!showProblemForm)}
                        className="btn-amber text-xs px-3.5 py-2 flex items-center gap-1.5 shrink-0 shadow-2xs font-semibold"
                      >
                        <Plus className="w-4 h-4" />
                        {showProblemForm ? 'Close Form' : 'Log Problem / Request Leverage'}
                      </button>
                    )}
                  </div>

                  {/* New Problem Form */}
                  {canEdit && showProblemForm && (
                    <form onSubmit={handleCreateProblem} className="p-4 bg-white border border-amber-200 rounded-2xl space-y-4 shadow-xs animate-in fade-in">
                      <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                        <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center gap-1.5">
                          <Plus className="w-4 h-4 text-amber-600" />
                          New Problem or Leverage Entry
                        </h4>
                        <span className="text-[11px] text-slate-500">Visible to team members & Admins</span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="text-[11px] font-semibold text-slate-700 block mb-1 uppercase tracking-wider">Type of Issue *</label>
                          <select
                            value={problemForm.issue_type}
                            onChange={(e) => setProblemForm({ ...problemForm, issue_type: e.target.value })}
                            className="input-field text-xs bg-white"
                          >
                            <option value="problem">🔴 Project Blocker / Problem</option>
                            <option value="leverage_request">⭐ Leverage Support Request</option>
                            <option value="general_issue">💡 General Issue / Concern</option>
                          </select>
                        </div>
                        <div className="sm:col-span-2">
                          <label className="text-[11px] font-semibold text-slate-700 block mb-1 uppercase tracking-wider">Title / Brief Summary *</label>
                          <input
                            type="text"
                            value={problemForm.title}
                            onChange={(e) => setProblemForm({ ...problemForm, title: e.target.value })}
                            placeholder="e.g. Client management delayed approval; need director level call..."
                            className="input-field text-xs bg-white"
                            required
                          />
                        </div>
                      </div>

                      <div>
                        <label className="text-[11px] font-semibold text-slate-700 block mb-1 uppercase tracking-wider">Detailed Description *</label>
                        <textarea
                          value={problemForm.description}
                          onChange={(e) => setProblemForm({ ...problemForm, description: e.target.value })}
                          placeholder="Describe what problems are coming, why the project is stuck, or what leverage support is needed..."
                          rows={3}
                          className="input-field text-xs bg-white min-h-[80px]"
                          required
                        />
                      </div>

                      <div className="flex items-center justify-end gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setShowProblemForm(false)}
                          className="btn-primary text-xs py-1.5 px-3"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={submittingProblem || !problemForm.title.trim() || !problemForm.description.trim()}
                          className="btn-amber text-xs py-1.5 px-4 font-semibold shadow-2xs disabled:opacity-50"
                        >
                          {submittingProblem ? 'Submitting...' : 'Post Entry'}
                        </button>
                      </div>
                    </form>
                  )}

                  {/* Filter Tabs */}
                  <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                    <div className="flex items-center gap-2">
                      {['all', 'open', 'resolved'].map((f) => (
                        <button
                          key={f}
                          onClick={() => setProblemFilter(f)}
                          className={`px-3 py-1 rounded-lg text-xs font-semibold capitalize transition-colors ${problemFilter === f ? 'bg-amber-100 text-amber-900 border border-amber-300' : 'text-slate-500 hover:text-slate-800'}`}
                        >
                          {f === 'all' ? `All Threads (${problems.length})` : f === 'open' ? `Open (${problems.filter(p => p.status !== 'resolved').length})` : `Resolved (${problems.filter(p => p.status === 'resolved').length})`}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Problems / Leverage List */}
                  {loadingProblems ? (
                    <div className="text-center py-8 text-xs text-slate-400">Loading discussion threads...</div>
                  ) : problems.length === 0 ? (
                    <div className="text-center py-10 bg-white border border-slate-200 rounded-2xl space-y-2">
                      <AlertTriangle className="w-8 h-8 text-slate-300 mx-auto" />
                      <p className="text-xs text-slate-500 font-medium">No project problems or leverage requests logged yet.</p>
                      <p className="text-[11px] text-slate-400">Click the button above to log project blockers or leverage needs.</p>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {problems
                        .filter(p => {
                          if (problemFilter === 'open') return p.status !== 'resolved';
                          if (problemFilter === 'resolved') return p.status === 'resolved';
                          return true;
                        })
                        .map(p => (
                          <div
                            key={p.id}
                            id={`sales-item-prob-${p.id}`}
                            className={`p-4 border rounded-2xl space-y-3.5 shadow-2xs transition-all ${highlightedItemKey === `prob-${p.id}` ? 'bg-amber-50/60 border-amber-400 ring-2 ring-amber-400' : 'bg-white border-slate-200'}`}
                          >
                            {/* Header */}
                            <div className="flex items-start justify-between gap-3">
                              <div className="space-y-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                  {p.issue_type === 'leverage_request' ? (
                                    <span className="text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300 px-2 py-0.5 rounded-full flex items-center gap-1">
                                      <Star className="w-3 h-3 fill-amber-500 text-amber-600" /> Leverage Request
                                    </span>
                                  ) : p.issue_type === 'problem' ? (
                                    <span className="text-[10px] font-bold bg-red-100 text-red-900 border border-red-300 px-2 py-0.5 rounded-full flex items-center gap-1">
                                      <ShieldAlert className="w-3 h-3 text-red-600" /> Project Blocker
                                    </span>
                                  ) : (
                                    <span className="text-[10px] font-bold bg-slate-100 text-slate-800 border border-slate-300 px-2 py-0.5 rounded-full flex items-center gap-1">
                                      <AlertCircle className="w-3 h-3 text-slate-600" /> General Concern
                                    </span>
                                  )}

                                  <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border ${p.status === 'resolved' ? 'bg-emerald-50 text-emerald-800 border-emerald-300' : p.status === 'in_progress' ? 'bg-blue-50 text-blue-800 border-blue-300' : 'bg-amber-50 text-amber-800 border-amber-300'}`}>
                                    {p.status === 'resolved' ? '✓ Resolved' : p.status === 'in_progress' ? '⏳ In Progress' : '⚡ Open'}
                                  </span>
                                </div>

                                <h4 className="font-bold text-sm text-slate-900 pt-0.5">{p.title}</h4>

                                <div className="text-[11px] text-slate-500 flex items-center gap-2">
                                  <span>Posted by <strong className="text-slate-700">{p.author_name || 'Team Member'}</strong> ({p.author_role || 'Staff'})</span>
                                  <span>•</span>
                                  <span>{new Date(p.created_at).toLocaleString()}</span>
                                </div>
                              </div>

                              <div className="flex items-center gap-2 shrink-0">
                                {/* Status Select dropdown */}
                                <select
                                  value={p.status}
                                  onChange={(e) => handleStatusChange(p.id, e.target.value)}
                                  disabled={!canEdit}
                                  className={`text-[11px] font-semibold bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-slate-700 focus:ring-amber-500 ${!canEdit ? 'opacity-80 cursor-default' : ''}`}
                                >
                                  <option value="open">Status: Open</option>
                                  <option value="in_progress">Status: In Progress</option>
                                  <option value="resolved">Status: Resolved</option>
                                </select>

                                {canEdit && (user?.role === 'admin' || user?.id === p.user_id) && (
                                  <button
                                    onClick={() => handleDeleteProblem(p.id)}
                                    className="text-slate-300 hover:text-red-500 transition-colors p-1"
                                    title="Delete Thread"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </div>

                            {/* Description Body */}
                            <div className="text-xs text-slate-800 whitespace-pre-wrap leading-relaxed p-3 bg-slate-50/70 rounded-xl border border-slate-100">
                              {p.description}
                            </div>

                            {/* Interactive Replies */}
                            <div className="pt-2 border-t border-slate-100 space-y-2.5">
                              <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                                <MessageSquare className="w-3.5 h-3.5 text-amber-600" />
                                Discussion & Replies ({p.replies?.length || 0})
                              </div>

                              {p.replies && p.replies.length > 0 && (
                                <div className="space-y-2 pl-2 sm:pl-3 border-l-2 border-amber-200/80">
                                  {p.replies.map(r => (
                                    <div key={r.id} className="p-2.5 bg-amber-50/30 rounded-xl border border-amber-100/70 text-xs space-y-1">
                                      <div className="flex items-center justify-between text-[11px]">
                                        <span className="font-bold text-slate-900 flex items-center gap-1">
                                          {r.author_name || 'User'}
                                          <span className="text-[10px] font-medium text-slate-500 capitalize">({r.author_role || 'staff'})</span>
                                        </span>
                                        <span className="text-[10px] text-slate-400">{new Date(r.created_at).toLocaleString()}</span>
                                      </div>
                                      <p className="text-slate-800 whitespace-pre-wrap leading-relaxed text-xs">{r.reply_text}</p>
                                    </div>
                                  ))}
                                </div>
                              )}

                              {/* Add Reply Input */}
                              {canEdit && (
                                <div className="flex items-center gap-2 pt-1">
                                  <input
                                    type="text"
                                    value={replyTextMap[p.id] || ''}
                                    onChange={(e) => setReplyTextMap({ ...replyTextMap, [p.id]: e.target.value })}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter' && !e.shiftKey) {
                                        e.preventDefault();
                                        handleCreateReply(p.id);
                                      }
                                    }}
                                    placeholder="Write a reply or provide leverage update..."
                                    className="input-field text-xs bg-slate-50/80 flex-1 py-1.5 focus:bg-white"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => handleCreateReply(p.id)}
                                    disabled={submittingReplyMap[p.id] || !replyTextMap[p.id]?.trim()}
                                    className="btn-amber text-xs py-1.5 px-3 flex items-center gap-1 font-semibold shrink-0 disabled:opacity-50"
                                  >
                                    {submittingReplyMap[p.id] ? 'Posting...' : 'Reply'}
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        ))}
                    </div>
                  )}
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
