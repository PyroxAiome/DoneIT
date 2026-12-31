import { useState, useEffect, useCallback } from 'react';
import { Trophy } from 'lucide-react';
import { api } from '../lib/api';

const formatRole = (role) =>
  role ? role.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : 'Team Member';

export default function EmployeeOfTheMonthBanner() {
  const [data, setData] = useState({ month: null, monthLabel: '', winners: [] });

  const loadWinners = useCallback(() => {
    api.getEmployeeOfTheMonth()
      .then((res) => {
        if (res && Array.isArray(res.winners)) {
          setData(res);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadWinners();
    const handleUpdate = () => loadWinners();
    window.addEventListener('eotm-updated', handleUpdate);
    return () => window.removeEventListener('eotm-updated', handleUpdate);
  }, [loadWinners]);

  if (!data.winners || data.winners.length === 0) return null;

  const isPlural = data.winners.length > 1;
  const shouldScroll = data.winners.length >= 2;

  const renderWinnerPill = (w, key) => (
    <span
      key={key}
      className="inline-flex items-center gap-2 px-3.5 py-1.5 sm:py-2 mx-2 rounded-full bg-white border border-amber-200 shadow-2xs shrink-0"
    >
      <span className="font-semibold text-gray-900 text-xs sm:text-sm">{w.name}</span>
      <span className="text-[10px] sm:text-[11px] font-medium uppercase tracking-wide text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200/70">
        {formatRole(w.role)}
      </span>
      {w.eotm_note && (
        <span className="text-[11px] sm:text-xs text-gray-500 italic">— {w.eotm_note}</span>
      )}
    </span>
  );

  return (
    <div className="bg-amber-50/90 border-b border-amber-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-2.5 sm:py-3.5 lg:py-4 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3.5">
        <div className="inline-flex items-center gap-1.5 bg-amber-500 text-white px-3 py-1.5 sm:py-2 rounded-full text-xs sm:text-[13px] font-semibold shrink-0 shadow-2xs w-fit">
          <Trophy className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
          <span>{isPlural ? 'Employees of the Month' : 'Employee of the Month'}</span>
          {data.monthLabel && (
            <span className="text-amber-100">• {data.monthLabel}</span>
          )}
        </div>

        <div className="flex-1 overflow-hidden eotm-marquee-wrap w-full">
          {shouldScroll ? (
            <div className="eotm-marquee-track items-center">
              <div className="flex items-center">
                {data.winners.map((w) => renderWinnerPill(w, `a-${w.user_id}`))}
                <span className="text-xs sm:text-sm font-medium text-amber-800 mx-4 shrink-0">
                  Congratulations to our top performers!
                </span>
              </div>
              <div className="flex items-center" aria-hidden="true">
                {data.winners.map((w) => renderWinnerPill(w, `b-${w.user_id}`))}
                <span className="text-xs sm:text-sm font-medium text-amber-800 mx-4 shrink-0">
                  Congratulations to our top performers!
                </span>
              </div>
            </div>
          ) : (
            <div className="flex items-center">
              {renderWinnerPill(data.winners[0], `single-${data.winners[0].user_id}`)}
              <span className="text-xs sm:text-sm font-medium text-amber-800 ml-2 hidden md:inline">
                Congratulations on outstanding performance!
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
