const API_BASE = '/api';

function getToken() {
  return localStorage.getItem('km_token');
}

async function request(endpoint, options = {}) {
  const token = getToken();
  const headers = { 'Content-Type': 'application/json', ...options.headers };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`${API_BASE}${endpoint}`, { ...options, headers });
  
  let data = {};
  const contentType = res.headers.get('content-type');
  if (contentType && contentType.includes('application/json')) {
    try {
      data = await res.json();
    } catch (e) {
      data = { error: 'Failed to parse JSON response from server' };
    }
  } else {
    try {
      const text = await res.text();
      if (text && (text.includes('<!DOCTYPE') || text.includes('<html'))) {
        data = { error: `Server route error (${res.status}). Please ensure server changes are deployed and restarted (pm2 restart all).` };
      } else {
        data = { error: text || `HTTP ${res.status}: ${res.statusText}` };
      }
    } catch (e) {
      data = { error: `HTTP ${res.status}: ${res.statusText}` };
    }
  }

  if (!res.ok) {
    throw new Error(data.error || `Request failed with status ${res.status}`);
  }
  return data;
}

export const api = {
  login: (email, password) =>
    request('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),

  me: () => request('/auth/me'),

  changePassword: (currentPassword, newPassword) =>
    request('/auth/change-password', { method: 'PUT', body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }) }),

  getEmployees: (all = false) =>
    request(`/employees?all=${all}`),

  createUser: (data) =>
    request('/users', { method: 'POST', body: JSON.stringify(data) }),

  deleteUser: (id) =>
    request(`/users/${id}`, { method: 'DELETE' }),

  updateUserStatus: (id, data) =>
    request(`/users/${id}/status`, { method: 'PUT', body: JSON.stringify(data) }),

  updateUser: (id, data) =>
    request(`/users/${id}`, { method: 'PUT', body: JSON.stringify(data) }),

  updateUserPermissions: (id, permissions) =>
    request(`/users/${id}/permissions`, { method: 'PUT', body: JSON.stringify(permissions) }),

  updateEmployeeTrainingLevel: (id, training_level) =>
    request(`/employees/${id}/training-level`, { method: 'PUT', body: JSON.stringify({ training_level }) }),

  getTasks: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.assignee_id) qs.set('assignee_id', params.assignee_id);
    if (params.status) qs.set('status', params.status);
    if (params.category) qs.set('category', params.category);
    if (params.pillar) qs.set('pillar', params.pillar);
    if (params.priority) qs.set('priority', params.priority);
    if (params.search) qs.set('search', params.search);
    if (params.date_range) qs.set('date_range', params.date_range);
    if (params.from) qs.set('from', params.from);
    if (params.to) qs.set('to', params.to);
    const q = qs.toString();
    return request(`/tasks${q ? '?' + q : ''}`);
  },

  getTask: (id) =>
    request(`/tasks/${id}`),

  createTask: (data) =>
    request('/tasks', { method: 'POST', body: JSON.stringify(data) }),

  updateTask: (id, data) =>
    request(`/tasks/${id}`, { method: 'PUT', body: JSON.stringify(data) }),

  deleteTask: (id) =>
    request(`/tasks/${id}`, { method: 'DELETE' }),

  addComment: (taskId, text, parentId) =>
    request(`/tasks/${taskId}/comments`, { method: 'POST', body: JSON.stringify({ comment_text: text, parent_id: parentId }) }),

  editComment: (taskId, commentId, text) =>
    request(`/tasks/${taskId}/comments/${commentId}`, { method: 'PUT', body: JSON.stringify({ comment_text: text }) }),

  deleteComment: (taskId, commentId) =>
    request(`/tasks/${taskId}/comments/${commentId}`, { method: 'DELETE' }),

  getComments: (taskId) =>
    request(`/tasks/${taskId}/comments`),

  getDashboardStats: () =>
    request('/dashboard/stats'),

  getNotifications: () =>
    request('/notifications'),

  markNotificationRead: (id) =>
    request(`/notifications/${id}/read`, { method: 'PUT' }),

  markAllNotificationsRead: () =>
    request('/notifications/read-all', { method: 'POST' }),

  deleteNotification: (id) =>
    request(`/notifications/${id}`, { method: 'DELETE' }),

  clearNotifications: () =>
    request('/notifications', { method: 'DELETE' }),

  getDailyLogs: (taskId) =>
    request(`/tasks/${taskId}/daily-logs`),

  saveDailyLog: (taskId, log_date, content) =>
    request(`/tasks/${taskId}/daily-logs`, {
      method: 'POST',
      body: JSON.stringify({ log_date, content }),
    }),

  deleteDailyLog: (taskId, logId) =>
    request(`/tasks/${taskId}/daily-logs/${logId}`, { method: 'DELETE' }),

  reactToDailyLog: (taskId, logId, reaction_type) =>
    request(`/tasks/${taskId}/daily-logs/${logId}/react`, {
      method: 'POST',
      body: JSON.stringify({ reaction_type }),
    }),

  addDailyLogComment: (taskId, logId, comment_text) =>
    request(`/tasks/${taskId}/daily-logs/${logId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ comment_text }),
    }),

  deleteDailyLogComment: (taskId, logId, commentId) =>
    request(`/tasks/${taskId}/daily-logs/${logId}/comments/${commentId}`, { method: 'DELETE' }),

  getExplanations: (taskId) =>
    request(`/tasks/${taskId}/explanations`),

  addExplanation: (taskId, explanation_text) =>
    request(`/tasks/${taskId}/explanations`, {
      method: 'POST',
      body: JSON.stringify({ explanation_text }),
    }),

  deleteExplanation: (taskId, expId) =>
    request(`/tasks/${taskId}/explanations/${expId}`, { method: 'DELETE' }),

  updateExplanation: (taskId, expId, explanation_text) =>
    request(`/tasks/${taskId}/explanations/${expId}`, {
      method: 'PUT',
      body: JSON.stringify({ explanation_text }),
    }),

  importBulkTasks: (tasks) =>
    request('/tasks/bulk', {
      method: 'POST',
      body: JSON.stringify({ tasks }),
    }),

  getPendingDependencies: () =>
    request('/dependencies/pending'),

  getDependencies: (taskId) =>
    request(`/tasks/${taskId}/dependencies`),

  createDependency: (taskId, tagee_id, dependency_text) =>
    request(`/tasks/${taskId}/dependencies`, {
      method: 'POST',
      body: JSON.stringify({ tagee_id, dependency_text }),
    }),

  replyDependency: (taskId, depId, reply_text) =>
    request(`/tasks/${taskId}/dependencies/${depId}/reply`, {
      method: 'PUT',
      body: JSON.stringify({ reply_text }),
    }),

  confirmDependency: (taskId, depId) =>
    request(`/tasks/${taskId}/dependencies/${depId}/confirm`, {
      method: 'PUT',
    }),

  // Projects
  getProjects: () =>
    request('/projects'),

  createProject: (data) =>
    request('/projects', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateProject: (id, data) =>
    request(`/projects/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  deleteProject: (id) =>
    request(`/projects/${id}`, { method: 'DELETE' }),

  getProjectMembers: (id) =>
    request(`/projects/${id}/members`),

  addProjectMember: (id, payload) =>
    request(`/projects/${id}/members`, {
      method: 'POST',
      body: JSON.stringify(typeof payload === 'object' ? payload : { user_id: payload }),
    }),

  updateProjectMemberPermissions: (id, userId, permissions) =>
    request(`/projects/${id}/members/${userId}/permissions`, {
      method: 'PUT',
      body: JSON.stringify(permissions),
    }),

  removeProjectMember: (id, userId) =>
    request(`/projects/${id}/members/${userId}`, { method: 'DELETE' }),

  getProjectTasks: (id, params = {}) => {
    const qs = new URLSearchParams();
    qs.set('project_id', id);
    if (params.assignee_id) qs.set('assignee_id', params.assignee_id);
    if (params.status) qs.set('status', params.status);
    if (params.category) qs.set('category', params.category);
    if (params.priority) qs.set('priority', params.priority);
    if (params.search) qs.set('search', params.search);
    const q = qs.toString();
    return request(`/tasks${q ? '?' + q : ''}`);
  },

  getTaskQuota: () => request('/tasks/quota'),

  // Site Inventory APIs
  getInventoryMaster: () => request('/inventory/master'),

  addInventoryMaster: (data) =>
    request('/inventory/master', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateInventoryMaster: (id, data) =>
    request(`/inventory/master/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  deleteInventoryMaster: (id) =>
    request(`/inventory/master/${id}`, {
      method: 'DELETE',
    }),

  getProjectInventory: (id) => request(`/projects/${id}/inventory`),

  logInwardMaterial: (id, data) =>
    request(`/projects/${id}/inventory/inward`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  logMaterialUsage: (id, data) =>
    request(`/projects/${id}/inventory/usage`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  logMaterialScrap: (id, data) =>
    request(`/projects/${id}/inventory/scrap`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  verifyDeliveryChallan: (projectId, receiptId, action, rejection_reason = '') =>
    request(`/projects/${projectId}/inventory/receipts/${receiptId}/verify`, {
      method: 'PUT',
      body: JSON.stringify({ action, rejection_reason }),
    }),

  resubmitMaterialReceipt: (projectId, receiptId, data) =>
    request(`/projects/${projectId}/inventory/receipts/${receiptId}/resubmit`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  verifyMaterialUsage: (projectId, usageId, action, rejection_reason = '') =>
    request(`/projects/${projectId}/inventory/usage/${usageId}/verify`, {
      method: 'PUT',
      body: JSON.stringify({ action, rejection_reason }),
    }),

  resubmitMaterialUsage: (projectId, usageId, data) =>
    request(`/projects/${projectId}/inventory/usage/${usageId}/resubmit`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  verifyMaterialScrap: (projectId, scrapId, action, rejection_reason = '') =>
    request(`/projects/${projectId}/inventory/scrap/${scrapId}/verify`, {
      method: 'PUT',
      body: JSON.stringify({ action, rejection_reason }),
    }),

  resubmitMaterialScrap: (projectId, scrapId, data) =>
    request(`/projects/${projectId}/inventory/scrap/${scrapId}/resubmit`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  logPhysicalAudit: (projectId, data) =>
    request(`/projects/${projectId}/inventory/physical-audit`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  verifyPhysicalAudit: (projectId, auditId, action, rejection_reason = '') =>
    request(`/projects/${projectId}/inventory/audits/${auditId}/verify`, {
      method: 'PUT',
      body: JSON.stringify({ action, rejection_reason }),
    }),

  // Document Vault APIs
  getProjectDocuments: (id) => request(`/projects/${id}/documents`),

  uploadProjectDocument: async (projectId, formData) => {
    const token = getToken();
    const res = await fetch(`/api/projects/${projectId}/documents/upload`, {
      method: 'POST',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: formData,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Upload failed');
    return data;
  },

  updateProjectDocument: async (projectId, docId, formDataOrData) => {
    const token = getToken();
    let res;
    if (formDataOrData instanceof FormData) {
      res = await fetch(`/api/projects/${projectId}/documents/${docId}`, {
        method: 'PUT',
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: formDataOrData,
      });
    } else {
      res = await fetch(`/api/projects/${projectId}/documents/${docId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(formDataOrData),
      });
    }
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Update failed');
    return data;
  },

  submitProjectDocument: (projectId, docId) =>
    request(`/projects/${projectId}/documents/${docId}/submit`, {
      method: 'PUT',
    }),

  verifyProjectDocument: (projectId, docId, action, rejection_reason = '') =>
    request(`/projects/${projectId}/documents/${docId}/verify`, {
      method: 'PUT',
      body: JSON.stringify({ action, rejection_reason }),
    }),

  deleteProjectDocument: (projectId, docId) =>
    request(`/projects/${projectId}/documents/${docId}`, { method: 'DELETE' }),

  // Repeated / Routine Review Tasks APIs
  getRepeatedTasks: () => request('/repeated-tasks'),

  getRepeatedTask: (id) => request(`/repeated-tasks/${id}`),

  createRepeatedTask: (data) =>
    request('/repeated-tasks', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateRepeatedTask: (id, data) =>
    request(`/repeated-tasks/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  deleteRepeatedTask: (id) =>
    request(`/repeated-tasks/${id}`, {
      method: 'DELETE',
    }),

  logRepeatedTaskReview: (id, data) =>
    request(`/repeated-tasks/${id}/reviews`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Sales Pipeline APIs
  getSalesGoals: (lakshyaType = '') => request(`/sales/goals${lakshyaType ? '?lakshya_type=' + lakshyaType : ''}`),

  createSalesGoal: (data) =>
    request('/sales/goals', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateSalesGoal: (id, data) =>
    request(`/sales/goals/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  deleteSalesGoal: (id) =>
    request(`/sales/goals/${id}`, { method: 'DELETE' }),

  getSalesTargets: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.assignee_id) qs.set('assignee_id', params.assignee_id);
    if (params.product_line) qs.set('product_line', params.product_line);
    if (params.period_type) qs.set('period_type', params.period_type);
    if (params.period_start) qs.set('period_start', params.period_start);
    if (params.lakshya_type) qs.set('lakshya_type', params.lakshya_type);
    const q = qs.toString();
    return request(`/sales/targets${q ? '?' + q : ''}`);
  },

  upsertSalesTargets: (targets = []) =>
    request('/sales/targets/upsert', {
      method: 'POST',
      body: JSON.stringify({ targets }),
    }),

  getSalesTargetProgress: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.period_type) qs.set('period_type', params.period_type);
    if (params.period_start) qs.set('period_start', params.period_start);
    if (params.assignee_id) qs.set('assignee_id', params.assignee_id);
    if (params.lakshya_type) qs.set('lakshya_type', params.lakshya_type);
    const q = qs.toString();
    return request(`/sales/targets/progress${q ? '?' + q : ''}`);
  },

  updateSalesTargetActual: (id, actual_count) =>
    request(`/sales/targets/${id}/actual`, {
      method: 'PUT',
      body: JSON.stringify({ actual_count }),
    }),

  getSalesLeads: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.stage) qs.set('stage', params.stage);
    if (params.category) qs.set('category', params.category);
    if (params.goal_id) qs.set('goal_id', params.goal_id);
    if (params.assignee_id) qs.set('assignee_id', params.assignee_id);
    if (params.region) qs.set('region', params.region);
    if (params.lead_source) qs.set('lead_source', params.lead_source);
    if (params.industry) qs.set('industry', params.industry);
    if (params.priority) qs.set('priority', params.priority);
    if (params.product_category) qs.set('product_category', params.product_category);
    if (params.month) qs.set('month', params.month);
    if (params.search) qs.set('search', params.search);
    if (params.date_filter && params.date_filter !== 'all') qs.set('date_filter', params.date_filter);
    if (params.start_date) qs.set('start_date', params.start_date);
    if (params.end_date) qs.set('end_date', params.end_date);
    if (params.updated_by) qs.set('updated_by', params.updated_by);
    const q = qs.toString();
    return request(`/sales/leads${q ? '?' + q : ''}`);
  },

  getSalesUpdates: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.category) qs.set('category', params.category);
    if (params.date_filter && params.date_filter !== 'all') qs.set('date_filter', params.date_filter);
    if (params.start_date) qs.set('start_date', params.start_date);
    if (params.end_date) qs.set('end_date', params.end_date);
    if (params.updated_by) qs.set('updated_by', params.updated_by);
    if (params.search) qs.set('search', params.search);
    if (params.limit) qs.set('limit', params.limit);
    const q = qs.toString();
    return request(`/sales/updates${q ? '?' + q : ''}`);
  },

  getSalesLead: (id) => request(`/sales/leads/${id}`),

  createSalesLead: (data) =>
    request('/sales/leads', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateSalesLead: (id, data) =>
    request(`/sales/leads/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  deleteSalesLead: (id) =>
    request(`/sales/leads/${id}`, { method: 'DELETE' }),

  updateSalesLeadStage: (id, new_stage, notes = '') =>
    request(`/sales/leads/${id}/stage`, {
      method: 'PUT',
      body: JSON.stringify({ new_stage, notes }),
    }),

  updateSalesLeadStrategy: (id, strategy) =>
    request(`/sales/leads/${id}/strategy`, {
      method: 'PUT',
      body: JSON.stringify({ strategy }),
    }),

  confirmSalesOrder: (id) =>
    request(`/sales/leads/${id}/confirm-order`, {
      method: 'POST',
    }),

  moveSalesLeadToCollection: (id) =>
    request(`/sales/leads/${id}/move-to-collection`, {
      method: 'POST',
    }),

  getSalesLeadHistory: (id) => request(`/sales/leads/${id}/history`),

  updateSalesStageHistoryNote: (id, historyId, notes) =>
    request(`/sales/leads/${id}/stage-history/${historyId}`, {
      method: 'PUT',
      body: JSON.stringify({ notes }),
    }),

  getSalesLeadContacts: (id) => request(`/sales/leads/${id}/contacts`),

  createSalesLeadContact: (id, data) =>
    request(`/sales/leads/${id}/contacts`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateSalesLeadContact: (id, cid, data) =>
    request(`/sales/leads/${id}/contacts/${cid}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  deleteSalesLeadContact: (id, cid) =>
    request(`/sales/leads/${id}/contacts/${cid}`, { method: 'DELETE' }),

  getSalesDailyLogs: (id) => request(`/sales/leads/${id}/daily-logs`),

  saveSalesDailyLog: (id, log_date, content) =>
    request(`/sales/leads/${id}/daily-logs`, {
      method: 'POST',
      body: JSON.stringify({ log_date, content }),
    }),

  deleteSalesDailyLog: (id, logId) =>
    request(`/sales/leads/${id}/daily-logs/${logId}`, { method: 'DELETE' }),

  addSalesDailyLogComment: (id, logId, comment_text) =>
    request(`/sales/leads/${id}/daily-logs/${logId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ comment_text }),
    }),

  createSalesActivity: (id, data) =>
    request(`/sales/leads/${id}/activities`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateSalesActivity: (id, activityId, data) =>
    request(`/sales/leads/${id}/activities/${activityId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  getSalesLeadProblems: (id) => request(`/sales/leads/${id}/problems`),

  createSalesLeadProblem: (id, data) =>
    request(`/sales/leads/${id}/problems`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateSalesLeadProblemStatus: (id, problemId, status) =>
    request(`/sales/leads/${id}/problems/${problemId}/status`, {
      method: 'PUT',
      body: JSON.stringify({ status }),
    }),

  createSalesLeadProblemReply: (id, problemId, reply_text) =>
    request(`/sales/leads/${id}/problems/${problemId}/replies`, {
      method: 'POST',
      body: JSON.stringify({ reply_text }),
    }),

  deleteSalesLeadProblem: (id, problemId) =>
    request(`/sales/leads/${id}/problems/${problemId}`, { method: 'DELETE' }),

  getSalesStats: (month = '', assigneeId = '') => {
    const params = new URLSearchParams();
    if (month) params.append('month', month);
    if (assigneeId) params.append('assignee_id', assigneeId);
    const queryString = params.toString();
    return request(`/sales/stats${queryString ? '?' + queryString : ''}`);
  },

  getSalesQuota: () => request('/sales/leads/quota'),
  
  // Employee Admin Feedback / Notes
  getEmployeeAdminNotes: (employeeId) => request(`/employees/${employeeId}/admin-notes`),
  createEmployeeAdminNote: (employeeId, data) =>
    request(`/employees/${employeeId}/admin-notes`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateEmployeeAdminNote: (employeeId, noteId, data) =>
    request(`/employees/${employeeId}/admin-notes/${noteId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  deleteEmployeeAdminNote: (employeeId, noteId) =>
    request(`/employees/${employeeId}/admin-notes/${noteId}`, {
      method: 'DELETE',
    }),

  // Monthly Employee Ratings System (1 = Highest, 5 = Lowest)
  getRatingCriteria: (includeInactive = false) =>
    request(`/ratings/criteria${includeInactive ? '?include_inactive=true' : ''}`),
  createRatingCriterion: (data) =>
    request('/ratings/criteria', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateRatingCriterion: (id, data) =>
    request(`/ratings/criteria/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  deleteRatingCriterion: (id) =>
    request(`/ratings/criteria/${id}`, { method: 'DELETE' }),
  getRatingRaters: () => request('/ratings/raters'),
  updateRatingRater: (userId, can_manage_ratings) =>
    request(`/ratings/raters/${userId}`, {
      method: 'PUT',
      body: JSON.stringify({ can_manage_ratings }),
    }),
  getRatingMembers: () => request('/ratings/members'),
  updateRatingMember: (userId, included_in_ratings) =>
    request(`/ratings/members/${userId}`, {
      method: 'PUT',
      body: JSON.stringify({ included_in_ratings }),
    }),
  getMyRatings: () => request('/ratings/me'),
  getRatingsOverview: (month = '') =>
    request(`/ratings/overview${month ? `?month=${encodeURIComponent(month)}` : ''}`),
  saveRatingEntry: (data) =>
    request('/ratings/entry', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  addRatingNote: (data) =>
    request('/ratings/notes', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getEmployeeOfTheMonth: (month = '') =>
    request(`/ratings/employee-of-the-month${month ? `?month=${encodeURIComponent(month)}` : ''}`),
  getTopPerformers: (month = '') =>
    request(`/ratings/top-performers${month ? `?month=${encodeURIComponent(month)}` : ''}`),
  toggleEmployeeOfTheMonth: (data) =>
    request('/ratings/eotm', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  raiseRatingConcern: (data) =>
    request('/ratings/concerns', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  resolveRatingConcern: (concernId, data) =>
    request(`/ratings/concerns/${concernId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  downloadRatingsExcel: async (month) => {
    const token = getToken();
    const res = await fetch(`/api/ratings/export?month=${encodeURIComponent(month)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      let msg = 'Failed to download Excel report';
      try { const j = await res.json(); msg = j.error || msg; } catch {}
      throw new Error(msg);
    }
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `DoneIt_Employee_Ratings_${month}.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
  },

  // Monthly Employee Targets (Standalone, Private, Manual Actuals)
  getMyTargets: () => request('/targets/me'),
  getTargetsOverview: (month = '') =>
    request(`/targets/overview${month ? `?month=${encodeURIComponent(month)}` : ''}`),
  createTarget: (data) =>
    request('/targets', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateTarget: (id, data) =>
    request(`/targets/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  deleteTarget: (id) =>
    request(`/targets/${id}`, { method: 'DELETE' }),
  copyTargetsMonth: (data) =>
    request('/targets/copy-month', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getTargetVerifiers: () => request('/targets/verifiers'),
  updateTargetVerifier: (userId, can_manage_targets) =>
    request(`/targets/verifiers/${userId}`, {
      method: 'PUT',
      body: JSON.stringify({ can_manage_targets }),
    }),
};
