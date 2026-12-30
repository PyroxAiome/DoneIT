import { useState, useEffect } from 'react';
import { Plus, FolderGit2, Users, LayoutList, MoreVertical, Trash2, Edit2 } from 'lucide-react';
import { api } from '../lib/api';
import ProjectFormModal from './ProjectFormModal';
import ConfirmDeleteModal from './ConfirmDeleteModal';

const PRODUCT_LABELS = {
  general: '🌐 General',
  home_automation: '🏠 Home Automation',
  fire_ready: '🔥 Fire-ready',
  victofire: '🧯 VictoFire',
  firesafety: '🧯 VictoFire',
};

const getProjectProductLabel = (project) => {
  const pl = project?.product_line || 'general';
  if (pl === 'other' && project?.product_line_other) {
    return `📌 ${project.product_line_other}`;
  }
  return PRODUCT_LABELS[pl] || `📦 ${pl}`;
};

export default function ProjectsList({ user, onProjectSelect }) {
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [productFilter, setProductFilter] = useState('');
  
  const [showForm, setShowForm] = useState(false);
  const [selectedProject, setSelectedProject] = useState(null);
  
  const [showDelete, setShowDelete] = useState(false);
  const [projectToDelete, setProjectToDelete] = useState(null);

  const loadProjects = async (isSilent = false) => {
    try {
      if (!isSilent && projects.length === 0) setLoading(true);
      const data = await api.getProjects();
      setProjects(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadProjects();
  }, []);

  const handleEdit = (project, e) => {
    e.stopPropagation();
    setSelectedProject(project);
    setShowForm(true);
  };

  const handleDelete = (project, e) => {
    e.stopPropagation();
    setProjectToDelete(project);
    setShowDelete(true);
  };

  const confirmDelete = async () => {
    try {
      await api.deleteProject(projectToDelete.id);
      setProjects(projects.filter(p => p.id !== projectToDelete.id));
      setShowDelete(false);
    } catch (err) {
      console.error(err);
      alert('Failed to delete project: ' + err.message);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin w-8 h-8 border-2 border-gray-300 border-t-amber-600 rounded-full" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-red-50 text-red-600 p-4 rounded-lg flex items-center justify-center">
        {error}
      </div>
    );
  }

  const customProducts = Array.from(
    new Set(
      projects
        .filter(p => p.product_line === 'other' && p.product_line_other)
        .map(p => p.product_line_other)
    )
  );

  const filteredProjects = projects.filter(p => {
    if (!productFilter) return true;
    const pl = p.product_line || 'general';
    if (productFilter.startsWith('other:')) {
      return pl === 'other' && p.product_line_other === productFilter.slice(6);
    }
    if (productFilter === 'victofire') {
      return pl === 'victofire' || pl === 'firesafety';
    }
    return pl === productFilter;
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-2">
          <FolderGit2 className="w-6 h-6 text-amber-600" />
          <h1 className="text-xl font-bold text-gray-900">Projects</h1>
        </div>
        
        <div className="flex items-center gap-2.5 flex-wrap">
          <select
            value={productFilter}
            onChange={(e) => setProductFilter(e.target.value)}
            className="px-3 py-2 text-xs font-medium text-gray-800 bg-white border border-amber-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-400 cursor-pointer"
          >
            <option value="">Product Choice (All)</option>
            <option value="home_automation">Home Automation</option>
            <option value="fire_ready">Fire-ready</option>
            <option value="victofire">VictoFire</option>
            <option value="general">General / All Products</option>
            {customProducts.map(cp => (
              <option key={cp} value={`other:${cp}`}>{cp}</option>
            ))}
          </select>

          {user.role === 'admin' && (
            <button
              onClick={() => {
                setSelectedProject(null);
                setShowForm(true);
              }}
              className="flex items-center gap-2 px-4 py-2 bg-amber-600 text-white rounded-lg hover:bg-amber-700 transition-colors shadow-sm text-sm font-medium cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              New Project
            </button>
          )}
        </div>
      </div>

      {filteredProjects.length === 0 ? (
        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-12 text-center">
          <FolderGit2 className="w-12 h-12 text-gray-300 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-gray-900 mb-2">
            {projects.length === 0 ? 'No projects found' : 'No matching projects'}
          </h3>
          <p className="text-gray-500 mb-6 max-w-md mx-auto">
            {projects.length === 0
              ? (user.role === 'admin' 
                ? 'Get started by creating your first project to organize tasks and team members.' 
                : 'You have not been assigned to any projects yet.')
              : 'No projects match the selected Product Choice filter.'}
          </p>
          {projects.length === 0 && user.role === 'admin' && (
            <button
              onClick={() => {
                setSelectedProject(null);
                setShowForm(true);
              }}
              className="inline-flex items-center gap-2 px-4 py-2 bg-amber-50 text-amber-700 rounded-lg hover:bg-amber-100 transition-colors text-sm font-medium"
            >
              <Plus className="w-4 h-4" />
              Create Project
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredProjects.map((project) => (
            <div
              key={project.id}
              onClick={() => onProjectSelect(project)}
              className="bg-white rounded-xl shadow-sm border border-gray-200 p-5 hover:shadow-md hover:border-amber-300 transition-all cursor-pointer group relative"
            >
              {user.role === 'admin' && (
                <div className="absolute top-4 right-4 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                  <button
                    onClick={(e) => handleEdit(project, e)}
                    className="p-1.5 text-gray-400 hover:text-amber-600 hover:bg-amber-50 rounded-md transition-colors"
                    title="Edit Project"
                  >
                    <Edit2 className="w-4 h-4" />
                  </button>
                  <button
                    onClick={(e) => handleDelete(project, e)}
                    className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-md transition-colors"
                    title="Delete Project"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              )}

              <div className="flex items-start justify-between mb-2">
                <div className="pr-16">
                  <h3 className="text-lg font-bold text-gray-900 group-hover:text-amber-700 transition-colors line-clamp-1">
                    {project.name}
                  </h3>
                  <span className="inline-block mt-1 text-[10px] font-semibold px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200/70">
                    {getProjectProductLabel(project)}
                  </span>
                </div>
              </div>
              
              <p className="text-sm text-gray-500 mb-6 line-clamp-2 h-10">
                {project.description || <span className="italic opacity-50">No description provided.</span>}
              </p>
              
              <div className="flex items-center justify-between pt-4 border-t border-gray-100">
                <div className="flex items-center gap-4">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-gray-600" title="Team Members">
                    <Users className="w-4 h-4 text-gray-400" />
                    {project.member_count}
                  </div>
                  <div className="flex items-center gap-1.5 text-xs font-medium text-gray-600" title="Tasks">
                    <LayoutList className="w-4 h-4 text-gray-400" />
                    {project.task_count}
                  </div>
                </div>
                
                <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-1 rounded-full ${
                  project.status === 'active' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' :
                  project.status === 'completed' ? 'bg-purple-50 text-purple-700 border border-purple-200' :
                  'bg-gray-100 text-gray-600 border border-gray-200'
                }`}>
                  {project.status}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {showForm && (
        <ProjectFormModal
          isOpen={showForm}
          onClose={() => setShowForm(false)}
          project={selectedProject}
          onProjectSaved={() => loadProjects(true)}
        />
      )}

      {showDelete && projectToDelete && (
        <ConfirmDeleteModal
          isOpen={showDelete}
          onClose={() => setShowDelete(false)}
          onConfirm={confirmDelete}
          title="Delete Project"
          message={`Are you sure you want to delete "${projectToDelete.name}"? This action cannot be undone.`}
        />
      )}
    </div>
  );
}
