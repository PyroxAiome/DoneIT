import { useState, useEffect, createContext, useContext } from 'react';
import { api } from './lib/api';
import Header from './components/Header';
import EmployeeOfTheMonthBanner from './components/EmployeeOfTheMonthBanner';
import LoginPage from './components/LoginPage';
import AdminDashboard from './components/AdminDashboard';
import ManagerDashboard from './components/ManagerDashboard';
import EmployeeDashboard from './components/EmployeeDashboard';
import ChangePasswordModal from './components/ChangePasswordModal';
import TaskDetailModal from './components/TaskDetailModal';
import SalesLeadDetailModal from './components/SalesLeadDetailModal';

export const AuthContext = createContext(null);

export function useAuth() {
  return useContext(AuthContext);
}

export default function App() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [detailTask, setDetailTask] = useState(null);
  const [detailLeadId, setDetailLeadId] = useState(null);
  const [detailLeadFocus, setDetailLeadFocus] = useState(null);

  useEffect(() => {
    const handleOpenLead = (e) => {
      if (e.detail?.leadId) {
        setDetailLeadFocus(e.detail.focus || null);
        setDetailLeadId(e.detail.leadId);
      }
    };
    window.addEventListener('open-sales-lead', handleOpenLead);
    return () => window.removeEventListener('open-sales-lead', handleOpenLead);
  }, []);

  useEffect(() => {
    const token = localStorage.getItem('km_token');
    if (token) {
      api.me()
        .then((u) => setUser(u))
        .catch(() => {
          localStorage.removeItem('km_token');
        })
        .finally(() => setLoading(false));
    } else {
      setLoading(false);
    }
  }, []);

  const handleLogin = (userData, token) => {
    localStorage.setItem('km_token', token);
    setUser(userData);
  };

  const handleLogout = () => {
    localStorage.removeItem('km_token');
    setUser(null);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-gray-100">
        <div className="animate-spin w-8 h-8 border-2 border-gray-300 border-t-gray-600 rounded-full" />
      </div>
    );
  }

  if (!user) {
    return <LoginPage onLogin={handleLogin} />;
  }

  return (
    <AuthContext.Provider value={user}>
      <div className="min-h-screen bg-gray-100">
        <Header user={user} onLogout={handleLogout} onChangePassword={() => setShowChangePassword(true)} onViewTask={(task) => setDetailTask(task)} />
        <EmployeeOfTheMonthBanner />
        <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
          {user.role === 'admin' && <AdminDashboard user={user} />}
          {user.role === 'manager' && <ManagerDashboard user={user} />}
          {!['admin', 'manager'].includes(user.role) && <EmployeeDashboard user={user} />}
        </main>
      </div>
      <ChangePasswordModal isOpen={showChangePassword} onClose={() => setShowChangePassword(false)} />
      {detailTask && (
        <TaskDetailModal
          isOpen={!!detailTask}
          onClose={() => setDetailTask(null)}
          task={detailTask}
          onTaskUpdated={() => {
            window.dispatchEvent(new CustomEvent('task-updated'));
          }}
        />
      )}
      {detailLeadId && (
        <SalesLeadDetailModal
          leadId={detailLeadId}
          isOpen={!!detailLeadId}
          initialFocus={detailLeadFocus}
          onClose={() => { setDetailLeadId(null); setDetailLeadFocus(null); }}
          user={user}
          onUpdated={() => {
            window.dispatchEvent(new CustomEvent('sales-updated'));
          }}
          canEditSales={['admin', 'manager', 'site_manager', 'sales_manager', 'sales_executive'].includes(user?.role) || !!user?.can_access_sales || !!user?.can_access_billing_lakshya || !!user?.can_access_collection_lakshya}
        />
      )}
    </AuthContext.Provider>
  );
}
