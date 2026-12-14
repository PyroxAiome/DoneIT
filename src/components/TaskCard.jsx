import { Clock, User, MessageSquare, ChevronRight, MoreHorizontal, Edit3, Trash2, RotateCcw, ShieldCheck } from 'lucide-react';
import React, { useState, useEffect } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../App';

const roleColorMap = {
  admin: { border: 'border-red-300', bg: 'bg-red-50', dot: 'bg-red-500' },
  manager: { border: 'border-blue-300', bg: 'bg-blue-50', dot: 'bg-blue-500' },
  employee: { border: 'border-gray-950', bg: 'bg-gray-50/50', dot: 'bg-gray-950' },
};

const priorityColorMap = {
  low: { border: 'border-slate-300', bg: 'bg-slate-100/50', dot: 'bg-slate-500' },
  medium: { border: 'border-blue-400', bg: 'bg-blue-100/40', dot: 'bg-blue-600' },
  high: { border: 'border-orange-400', bg: 'bg-orange-100/40', dot: 'bg-orange-600' },
  urgent: { border: 'border-red-400', bg: 'bg-red-100/45', dot: 'bg-red-600' },
};

const priorityStyles = {
  low: 'text-slate-700 border-slate-300 bg-slate-100',
  medium: 'text-blue-700 border-blue-300 bg-blue-100',
  high: 'text-orange-700 border-orange-300 bg-orange-100',
  urgent: 'text-red-700 border-red-300 bg-red-100',
};

const statusLabels = {
  todo: 'To Do', in_progress: 'In Progress', under_review: 'Under Review',
  completed: 'Completed',
};

const statusStyles = {
  todo: 'text-gray-500 border-gray-200 bg-gray-50',
  in_progress: 'text-blue-600 border-blue-200 bg-blue-50',
  under_review: 'text-purple-600 border-purple-200 bg-purple-50',
  completed: 'text-emerald-600 border-emerald-200 bg-emerald-50',
};

const canModifyTask = (user, task) => {
  if (!user) return false;
  if (user.role === 'intern') return false; // Interns cannot edit task definition
  if (user.role === 'admin') return true;
  if (user.role === 'manager') {
    return task.creator_id === user.id || (!['admin', 'manager'].includes(task.creator_role) && task.creator_department === user.department);
  }
  return task.creator_id === user.id;
};

const canDeleteTask = (user, task) => {
  if (!user) return false;
  if (user.role === 'intern') return false; // Interns cannot delete tasks
  if (task.status === 'completed') {
    return user.role === 'admin';
  }
  return canModifyTask(user, task);
};

const formatDescription = (desc) => {
  if (!desc) return '';
  if (desc.trim().startsWith('{"type":"excalidraw/clipboard"')) {
    try {
      const data = JSON.parse(desc);
      const texts = data.elements
        ?.filter(el => el.type === 'text' && el.text)
        .map(el => el.text.trim())
        .filter(Boolean);
      if (texts && texts.length > 0) {
        return `🎨 [Excalidraw] : ${texts.join(' | ')}`;
      }
      return '🎨 [Excalidraw Drawing/Diagram]';
    } catch (e) {
      return '🎨 [Excalidraw Drawing/Diagram]';
    }
  }
  return desc.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
};

function TaskCard({ task, compact, onEdit, onDelete, onSelect, onViewDetail, onVerificationNeeded, readOnly }) {
  const user = useAuth();
  const colors = priorityColorMap[task.priority] || priorityColorMap.medium;
  const [showMenu, setShowMenu] = useState(false);
  const [fbCount, setFbCount] = useState(0);
  const isOverdue = task.due_date && new Date(task.due_date) < new Date() && task.status !== 'completed';
  const statusActions = ['todo', 'in_progress', 'under_review', 'completed'].filter(s => s !== task.status);

  useEffect(() => {
    api.getComments(task.id).then(c => setFbCount(c.length)).catch(() => {});
  }, [task.id]);

  const handleStatusChange = async (newStatus) => {
    const isInternTask = task.assignee_role === 'intern' || Boolean(task.assignee_mentor_id);
    const mentorId = Number(task.assignee_mentor_id || task.mentor_id);
    const isAssignedMentor = Boolean(mentorId && Number(user?.id) === mentorId);

    let stageVerifications = [];
    try {
      const raw = task.stage_verifications;
      stageVerifications = typeof raw === 'string' ? JSON.parse(raw) : (raw || []);
    } catch (e) {
      stageVerifications = [];
    }
    const mentorHasVerified = Array.isArray(stageVerifications) && stageVerifications.some(sv => Number(sv.verified_by_id) === mentorId);

    if (isInternTask && !mentorHasVerified && !isAssignedMentor) {
      const mentorDisplayName = task.mentor_name || 'Assigned Mentor';
      alert(`Mentor Verification Required: This task assigned to Intern "${task.assignee_name || 'Intern'}" must first be verified & signed-off by their assigned Mentor (${mentorDisplayName}). Admin verification can only be done AFTER mentor sign-off.`);
      setShowMenu(false);
      return;
    }
    if (newStatus === 'completed' && (user?.role === 'admin' || Number(task.verifier_id) === Number(user?.id))) {
      if (onViewDetail) {
        onViewDetail(task);
        setShowMenu(false);
        return;
      }
    }
    try {
      const result = await api.updateTask(task.id, { status: newStatus });
      if (result && result.verificationRequired) {
        if (onVerificationNeeded) {
          onVerificationNeeded({ ...task, status: 'under_review' });
        } else if (onViewDetail) {
          onViewDetail({ ...task, status: 'under_review' });
        }
      }
      if (onEdit) onEdit();
    } catch {}
    setShowMenu(false);
  };

  if (compact) {
    return (
      <div className={`flex items-center gap-3 px-4 py-3 rounded-lg border ${colors.border} ${colors.bg} group cursor-pointer hover:shadow-sm transition-all`} onClick={() => onViewDetail?.(task)}>
        <div className={`w-2 h-2 rounded-full ${colors.dot} shrink-0`} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm text-gray-800 truncate font-medium">{task.title}</span>
            {task.project_name && (
              <span className="text-[8px] sm:text-[9px] font-semibold px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200/60" title={`Project: ${task.project_name}`}>
                📁 {task.project_name}
              </span>
            )}
          </div>
          <div className="flex items-center gap-3 text-xs text-gray-500 mt-0.5">
            {task.group_assignees && task.group_assignees.length > 1 ? (
              <span className="flex items-center gap-1 font-bold text-gray-800" title={task.group_assignees.join(', ')}>
                <User className="w-3 h-3" />
                {task.group_assignees.join(', ')}
              </span>
            ) : task.assignee_name ? (
              <span className="flex items-center gap-1 font-bold text-gray-800">
                <User className="w-3 h-3" />
                {task.assignee_name}
              </span>
            ) : null}
            {(task.start_date || task.due_date) && (
              <span className={`flex items-center gap-1 ${isOverdue ? 'text-red-500' : ''}`}>
                <Clock className="w-3 h-3" />
                {task.start_date && task.due_date
                  ? `${task.start_date} → ${task.due_date}`
                  : task.start_date
                  ? `Start: ${task.start_date}`
                  : task.due_date}
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <span className={`text-[10px] px-1.5 py-0.5 rounded border capitalize ${statusStyles[task.status] || 'text-gray-500 border-gray-200 bg-gray-50'}`}>
            {statusLabels[task.status] || task.status}
          </span>
          <span className={`text-[10px] px-1.5 py-0.5 rounded border capitalize ${priorityStyles[task.priority]}`}>{task.priority}</span>
        </div>
        <ChevronRight className="w-4 h-4 text-gray-400 shrink-0" />
      </div>
    );
  }

  return (
    <div className={`bg-white border rounded-xl shadow-sm hover:shadow-md transition-shadow p-3 sm:p-4 border-l-4 ${colors.border.replace('border', 'border-l')} ${colors.bg} group relative z-10 hover:z-50 cursor-pointer ${task.is_red_flagged ? 'ring-2 ring-red-500 border-red-500 bg-red-50/30' : 'border-gray-200'}`} onClick={() => onViewDetail?.(task)}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            <div className={`w-2 h-2 rounded-full ${colors.dot} shrink-0`} />
            <h3 className="font-semibold text-gray-900 text-xs sm:text-sm whitespace-normal leading-snug">{task.title}</h3>
          </div>

          {task.is_red_flagged && (
            <div className="mt-2 p-2 bg-red-100/90 border border-red-300 rounded-lg flex items-start gap-1.5 text-[11px] text-red-950 font-medium animate-in fade-in">
              <span className="shrink-0 text-xs">🚩</span>
              <div className="min-w-0">
                <span className="font-bold text-red-950 uppercase text-[9px] block tracking-wide">Red Flag (Forced Compromise):</span>
                <p className="text-red-900 text-[11px] line-clamp-2">{task.red_flag_reason || 'Proceeded under forced constraint'}</p>
              </div>
            </div>
          )}
          <div className="flex items-center gap-2 sm:gap-2.5 mt-2 text-[10px] sm:text-xs text-gray-500 flex-wrap">
            <span className={`text-[9px] sm:text-[10px] px-1.5 py-0.5 rounded border capitalize font-semibold ${statusStyles[task.status] || 'text-gray-500 border-gray-200 bg-gray-50'}`}>
              {statusLabels[task.status] || task.status}
            </span>
            <span className={`text-[9px] sm:text-[10px] px-1.5 py-0.5 rounded border capitalize font-semibold ${priorityStyles[task.priority]}`}>{task.priority}</span>
            {task.pillar === 'vishwas' && (
              <span className="text-[9px] sm:text-[10px] px-1.5 py-0.5 rounded border font-semibold bg-blue-50 text-blue-700 border-blue-200 flex items-center gap-1">
                🛡️ Vishwas
              </span>
            )}
            {task.pillar === 'avishkar' && (
              <span className="text-[9px] sm:text-[10px] px-1.5 py-0.5 rounded border font-semibold bg-amber-50 text-amber-700 border-amber-200 flex items-center gap-1">
                💡 Avishkar
              </span>
            )}
            {task.pillar === 'nirantar' && (
              <>
                <span className="text-[9px] sm:text-[10px] px-1.5 py-0.5 rounded border font-semibold bg-purple-50 text-purple-700 border-purple-200 flex items-center gap-1">
                  🔁 Nirantar {task.vacancies_count > 0 ? `(${task.vacancies_count} Vacancies)` : ''}
                </span>
                {task.hiring_department && (
                  <span className="text-[9px] sm:text-[10px] px-1.5 py-0.5 rounded border font-semibold bg-purple-100/60 text-purple-900 border-purple-300 flex items-center gap-1">
                    🏢 {task.hiring_department}
                  </span>
                )}
                {task.hiring_stage && (
                  <span className="text-[9px] sm:text-[10px] px-1.5 py-0.5 rounded border font-medium bg-amber-50 text-amber-800 border-amber-200 flex items-center gap-1">
                    📌 {task.hiring_stage}
                  </span>
                )}
              </>
            )}
            {task.pillar === 'saksham' && (
              <>
                <span className="text-[9px] sm:text-[10px] px-1.5 py-0.5 rounded border font-semibold bg-amber-50 text-amber-800 border-amber-300 flex items-center gap-1">
                  ⚡ Saksham
                </span>
                {task.training_module && (
                  <span className="text-[9px] sm:text-[10px] px-1.5 py-0.5 rounded border font-semibold bg-amber-100/80 text-amber-950 border-amber-400 flex items-center gap-1">
                    📚 {task.training_module}
                  </span>
                )}
                {task.training_video_url && (
                  <span className="text-[9px] sm:text-[10px] px-1.5 py-0.5 rounded border font-medium bg-red-50 text-red-700 border-red-200 flex items-center gap-1">
                    ▶️ Video Lesson
                  </span>
                )}
              </>
            )}
            {task.pillar === 'upakaram' && (
              <span className="text-[9px] sm:text-[10px] px-1.5 py-0.5 rounded border font-semibold bg-purple-50 text-purple-800 border-purple-300 flex items-center gap-1">
                🚀 Upakaram
              </span>
            )}
            {task.category && task.category !== 'General' && (
              <span className="text-[9px] sm:text-[10px] px-1.5 py-0.5 rounded border font-medium bg-gray-50 text-gray-600 border-gray-200">
                {task.category}
              </span>
            )}
            {task.group_assignees && task.group_assignees.length > 1 ? (
              <span className="flex items-center gap-1 font-bold text-gray-800" title={task.group_assignees.join(', ')}>
                <User className="w-2.5 h-2.5 sm:w-3 sm:h-3 text-gray-500" />
                {task.group_assignees.join(', ')}
              </span>
            ) : task.assignee_name ? (
              <span className="flex items-center gap-1 font-bold text-gray-800">
                <User className="w-2.5 h-2.5 sm:w-3 sm:h-3 text-gray-500" />
                {task.assignee_name}
              </span>
            ) : null}
            <span className="flex items-center gap-1 font-medium text-amber-800 text-[9px] sm:text-[10px]" title={`Verifier: ${task.verifier_name || 'Admin'}`}>
              <ShieldCheck className="w-2.5 h-2.5 sm:w-3 sm:h-3 text-amber-600" />
              Verifier: <strong className="font-semibold">{task.verifier_name || 'Admin'}</strong>
            </span>
            {task.duration_type === 'short_term' ? (
              <span className="text-[9px] sm:text-[10px] px-1.5 py-0.5 rounded border font-semibold bg-amber-50 text-amber-800 border-amber-300 flex items-center gap-1">
                ⚡ Short-Term Task
              </span>
            ) : task.duration_type === 'long_term' ? (
              <span className="text-[9px] sm:text-[10px] px-1.5 py-0.5 rounded border font-semibold bg-purple-50 text-purple-800 border-purple-300 flex items-center gap-1">
                🏔️ Long-Term Task
              </span>
            ) : (task.start_date || task.due_date) && (
              <span className={`flex items-center gap-1 ${isOverdue ? 'text-red-500 font-semibold' : ''}`}>
                <Clock className="w-2.5 h-2.5 sm:w-3 sm:h-3" />
                {task.start_date && task.due_date
                  ? `${task.start_date} → ${task.due_date}`
                  : task.start_date
                  ? `Start: ${task.start_date}`
                  : task.due_date}
              </span>
            )}
            {task.estimated_hours > 0 && (
              <span>{task.estimated_hours}h est.</span>
            )}
            {(() => {
              let svs = [];
              try {
                const raw = task.stage_verifications;
                svs = typeof raw === 'string' ? JSON.parse(raw) : (raw || []);
              } catch (e) {
                svs = [];
              }
              const last = Array.isArray(svs) && svs.length > 0 ? svs[svs.length - 1] : null;
              if (last?.type === 'stage_move_back' || last?.type === 'admin_redo_request' || last?.status === 'redo_required') {
                return (
                  <span className="text-[9px] sm:text-[10px] px-1.5 py-0.5 rounded border font-semibold bg-amber-50 text-amber-900 border-amber-300 flex items-center gap-1" title={last.reason ? `Moved Back: ${last.reason}` : 'Returned to earlier stage'}>
                    <RotateCcw className="w-2.5 h-2.5 text-amber-600" /> Moved Back
                  </span>
                );
              }
              if (last?.status === 'changes_requested') {
                return (
                  <span className="text-[9px] sm:text-[10px] px-1.5 py-0.5 rounded border font-semibold bg-amber-50 text-amber-900 border-amber-300 flex items-center gap-1">
                    ⚠️ Plan Revision Requested
                  </span>
                );
              }
              if (last?.status === 'pending_approval') {
                return (
                  <span className="text-[9px] sm:text-[10px] px-1.5 py-0.5 rounded border font-semibold bg-amber-50 text-amber-800 border-amber-200 flex items-center gap-1">
                    <Clock className="w-2.5 h-2.5" /> Stage Review Pending
                  </span>
                );
              }
              return null;
            })()}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {!readOnly && canDeleteTask(user, task) && (
            <button onClick={(e) => { e.stopPropagation(); onDelete?.(task); }} className="p-1 hover:bg-red-50 rounded text-gray-400 hover:text-red-500 transition-colors" title="Delete task">
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
          {!readOnly && (
            <div className="relative">
              <button onClick={(e) => { e.stopPropagation(); setShowMenu(!showMenu); }} className="p-1 hover:bg-gray-100 rounded transition-all" title="Task actions">
                <MoreHorizontal className="w-4 h-4 text-gray-400" />
              </button>
              {showMenu && (
                <>
                  <div className="fixed inset-0 z-10" onClick={(e) => { e.stopPropagation(); setShowMenu(false); }} />
                  <div className="absolute right-0 top-8 w-48 bg-white border border-gray-200 rounded-xl shadow-lg py-1 z-20" onClick={(e) => e.stopPropagation()}>
                    {user?.role !== 'intern' && (
                      <>
                        <div className="px-3 py-1.5 text-[10px] text-gray-400 uppercase tracking-wider">Set Priority</div>
                        {['urgent', 'high', 'medium', 'low'].filter(p => p !== task.priority).map(p => (
                          <button key={p} onClick={() => { api.updateTask(task.id, { priority: p }).then(() => onEdit?.()); setShowMenu(false); }} className="w-full text-left px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 capitalize">{p}</button>
                        ))}
                        <div className="border-t border-gray-100 my-1" />
                      </>
                    )}
                    <div className="px-3 py-1.5 text-[10px] text-gray-400 uppercase tracking-wider">Set Status</div>
                    {statusActions.map(s => (
                      <button key={s} onClick={() => handleStatusChange(s)} className="w-full text-left px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50">{statusLabels[s]}</button>
                    ))}
                    {canModifyTask(user, task) && (
                      <>
                        <div className="border-t border-gray-100 my-1" />
                        <div className="px-3 py-1.5 text-[10px] text-gray-400 uppercase tracking-wider">Set Track</div>
                        {[
                          { id: 'general', label: 'General Task', icon: '📋', allowed: true },
                          { id: 'vishwas', label: 'Vishwas Track', icon: '🛡️', allowed: true },
                          { id: 'avishkar', label: 'Avishkar Track', icon: '💡', allowed: true },
                          { id: 'nirantar', label: 'Nirantar Track', icon: '🔁', allowed: user?.role === 'admin' || user?.can_access_nirantar },
                          { id: 'saksham', label: 'Saksham Track', icon: '⚡', allowed: user?.role === 'admin' || user?.can_access_saksham },
                        ].filter(p => p.allowed && p.id !== (task.pillar || 'general')).map(p => (
                          <button
                            key={p.id}
                            onClick={() => {
                              api.updateTask(task.id, { pillar: p.id }).then(() => onEdit?.());
                              setShowMenu(false);
                            }}
                            className="w-full text-left px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 flex items-center gap-1.5"
                          >
                            <span>{p.icon}</span> Move to {p.label}
                          </button>
                        ))}
                      </>
                    )}
                    {canModifyTask(user, task) && (
                      <>
                        <div className="border-t border-gray-100 my-1" />
                        <button onClick={() => { onSelect?.(task); setShowMenu(false); }} className="w-full text-left px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 flex items-center gap-2">
                          <Edit3 className="w-3.5 h-3.5" /> Edit Task
                        </button>
                      </>
                    )}
                    {canDeleteTask(user, task) && (
                      <button onClick={() => { onDelete?.(task); setShowMenu(false); }} className="w-full text-left px-3 py-1.5 text-sm text-red-600 hover:bg-red-50 flex items-center gap-2">
                        <Trash2 className="w-3.5 h-3.5" /> Delete Task
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Task Description & Logical Explanation with Hover Full-Text Pop-up */}
      <div className="mt-1.5 sm:mt-2 text-[11px] sm:text-xs text-gray-500 space-y-0.5">
        {task.description && (
          <p className="line-clamp-2 text-gray-600 leading-relaxed">
            {formatDescription(task.description)}
          </p>
        )}
        {task.logical_explanation && (
          <p className="text-gray-400 italic line-clamp-1">
            {task.logical_explanation.length > 60 ? task.logical_explanation.slice(0, 60) + '...' : task.logical_explanation}
          </p>
        )}

        {/* Hover Pop-up showing complete full text when card is hovered (pops UP in native app theme) */}
        {(task.description || task.logical_explanation) && (
          <div className="absolute left-0 right-0 bottom-full mb-2.5 hidden group-hover:block z-50 pointer-events-none p-3.5 bg-white text-gray-900 rounded-xl shadow-xl border border-gray-200 text-left space-y-2 min-w-[280px] max-w-md animate-in fade-in duration-150">
            <div>
              <div className="flex items-center gap-1.5 mb-1.5">
                <span className={`w-2 h-2 rounded-full ${colors.dot} shrink-0`} />
                <span className="font-bold text-xs text-gray-900 leading-snug">{task.title}</span>
              </div>
              {task.description && (
                <div className="mt-1">
                  <span className="text-[10px] text-gray-400 uppercase font-semibold block">Full Task Details:</span>
                  <p className="text-xs text-gray-700 whitespace-pre-wrap leading-relaxed mt-0.5 font-normal max-h-48 overflow-y-auto">
                    {formatDescription(task.description)}
                  </p>
                </div>
              )}
              {task.logical_explanation && (
                <div className="mt-2 pt-2 border-t border-gray-100">
                  <span className="text-[10px] text-amber-700 uppercase font-semibold block">Logical Explanation / Reasoning:</span>
                  <p className="text-xs text-gray-600 italic mt-0.5 leading-relaxed">
                    {task.logical_explanation}
                  </p>
                </div>
              )}
            </div>
            {(task.project_name || task.assignee_name) && (
              <div className="text-[10px] text-gray-500 pt-1.5 border-t border-gray-100 flex items-center justify-between">
                <span>{task.project_name ? `📁 ${task.project_name}` : ''}</span>
                <span>{task.assignee_name ? `👤 ${task.assignee_name}` : ''}</span>
              </div>
            )}
            <div className="absolute -bottom-1.5 left-6 w-3 h-3 bg-white rotate-45 border-b border-r border-gray-200"></div>
          </div>
        )}
      </div>

      <div className="mt-2 sm:mt-2.5 pt-1 sm:pt-1.5 border-t border-dashed border-gray-100 flex items-center justify-between gap-1.5 text-[9px] sm:text-[10px] text-gray-400 flex-wrap">
        <div>
          {task.creator_id && Number(task.creator_id) === Number(task.assignee_id) ? (
            <span className="bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded font-medium">
              Self Created: <span className="font-bold text-gray-800">{task.creator_name || 'Self'}</span>
            </span>
          ) : (
            <span>
              Created by <span className="font-bold text-gray-900">{task.creator_name || 'System'}</span>
              {task.creator_role && (
                <span className={`text-[8px] sm:text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded font-semibold ml-1.5 ${
                  task.creator_role === 'admin' 
                    ? 'bg-red-50 text-red-600 border border-red-100' 
                    : 'bg-blue-50 text-blue-600 border border-blue-100'
                }`}>
                  {task.creator_role}
                </span>
              )}
            </span>
          )}
        </div>

        {task.status === 'completed' ? (
          <span 
            className="text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200/80 font-medium text-[9px] flex items-center gap-1"
            title={task.verifier_name && task.verifier_name !== 'Admin' ? `Verified by assigned verifier (${task.verifier_name}) & finalized by ${task.completer_name || 'Admin'}` : `Verified by ${task.completer_name || 'Admin'}`}
          >
            ✅ Verified: {task.verifier_name && task.verifier_name !== 'Admin' ? `${task.verifier_name} & ${task.completer_name || 'Admin'}` : (task.completer_name || task.verifier_name || 'Admin')}
          </span>
        ) : task.status === 'under_review' ? (
          <div className="flex items-center gap-1 flex-wrap justify-end">
            {task.verifier_verified_at ? (
              <span className="text-blue-800 bg-blue-50 px-2 py-0.5 rounded border border-blue-300 font-medium text-[9px]" title={`Verified by assigned verifier (${task.verifier_name || 'Verifier'}). Awaiting Admin final completion.`}>
                🛡️ Verified by {Number(task.verifier_id) === Number(user?.id) ? 'You' : (task.verifier_name || 'Verifier')} (Pending Admin)
              </span>
            ) : (
              <span className={`px-2 py-0.5 rounded border font-medium text-[9px] ${
                Number(task.verifier_id) === Number(user?.id)
                  ? 'bg-amber-100 text-amber-900 border-amber-300 font-bold animate-pulse'
                  : 'bg-amber-50 text-amber-800 border-amber-200'
              }`} title={`Awaiting verification review by ${task.verifier_name || 'Admin'}`}>
                🛡️ Verifier: {Number(task.verifier_id) === Number(user?.id) ? 'You (Review)' : `${task.verifier_name || 'Admin'} (Review)`}
              </span>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-1 flex-wrap justify-end">
            <span className={`px-1.5 py-0.5 rounded border font-medium text-[9px] ${
              task.verifier_id && Number(task.verifier_id) === Number(user?.id)
                ? 'bg-purple-100 text-purple-900 border-purple-300 font-semibold'
                : 'text-purple-700 bg-purple-50 border-purple-200/60'
            }`} title={`Task verifier: ${task.verifier_name || 'Admin'} (${task.verifier_role || (task.verifier_id ? 'Verifier' : 'Default Admin')})`}>
              🛡️ Verifier: {task.verifier_id && Number(task.verifier_id) === Number(user?.id) ? 'You' : (task.verifier_name || 'Admin')}
            </span>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between mt-2 sm:mt-2.5 pt-1.5 sm:pt-2 border-t border-gray-100">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[9px] sm:text-[10px] uppercase text-gray-400 font-semibold">{task.category}</span>
          {task.project_name && (
            <span className="text-[8px] sm:text-[9px] font-semibold px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200/60" title={`Project: ${task.project_name}`}>
              📁 {task.project_name}
            </span>
          )}
        </div>
        <span className="text-[10px] sm:text-[11px] text-gray-400 flex items-center gap-1">
          <MessageSquare className="w-2.5 h-2.5 sm:w-3 sm:h-3" /> {fbCount}
        </span>
      </div>
    </div>
  );
}

export default React.memo(TaskCard);
