import React, { useState, useEffect, useMemo } from 'react';
import { toast } from './ui';
import { motion } from 'motion/react';
import { ArrowLeft, Save, Activity, Settings, User } from 'lucide-react';
import { useParams, useNavigate } from 'react-router-dom';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, Legend, ResponsiveContainer } from 'recharts';
import { adminRequest } from './adminSessionClient';
import { CnCallbackSwitch } from './CnCallbackSwitch';
import AppIntegrationCheck from './AppIntegrationCheck';
import AppVersionForm from './AppVersionForm';
import { useThemeMode } from './theme';

export default function AppDetails() {
    const { appId } = useParams<{ appId: string }>();
    const navigate = useNavigate();
    const { theme } = useThemeMode();

    const [appData, setAppData] = useState<any>(null);
    const [users, setUsers] = useState<any[]>([]);
    const [permissions, setPermissions] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [savedCheck, setSavedCheck] = useState({ appId: '', revision: 0 });
    const [denied, setDenied] = useState(false);

    // Edit form state
    const [displayName, setDisplayName] = useState('');
    const [callbackUrl, setCallbackUrl] = useState('');
    const [allowCnCallback, setAllowCnCallback] = useState(false);
    const [useAgentLimit, setUseAgentLimit] = useState(false);

    // Stats state
    const [statsData, setStatsData] = useState<any>(null);
    const [selectedUser, setSelectedUser] = useState<string>('all');
    const [loadingStats, setLoadingStats] = useState(false);

    const authFetch = async (path: string, options: any = {}) => {
        const response = await adminRequest(path, options);
        // A signed-in person without an administrator session sees an explanation, not a second sign-in page.
        if (response.status === 401 || response.status === 403) setDenied(true);
        return response;
    };

    const fetchData = async () => {
        setLoading(true);
        try {
            const [appRes, pRes, uRes] = await Promise.all([
                authFetch('/admin/apps'),
                authFetch('/admin/permissions'),
                authFetch('/admin/users')
            ]);

            if (appRes.ok && pRes.ok && uRes.ok) {
                const apps = await appRes.json();
                const perms = await pRes.json();
                const usrs = await uRes.json();

                const currentApp = apps.find((a: any) => a.app_id === appId);
                if (currentApp) {
                    setAppData(currentApp);
                    setDisplayName(currentApp.app_name);
                    setCallbackUrl(currentApp.callback_url || '');
                    setAllowCnCallback(currentApp.allow_cn_callback === 1);
                    setUseAgentLimit(currentApp.use_agent_limit === 1);
                }

                setPermissions(perms.filter((p: any) => p.app_id === appId));
                setUsers(usrs);
            }
        } catch (e) {
            console.error(e);
        } finally {
            setLoading(false);
        }
    };

    const fetchStats = async () => {
        setLoadingStats(true);
        try {
            const res = await authFetch(`/admin/stats/quota?app_id=${encodeURIComponent(appId || '')}`);
            if (res.ok) {
                const data = await res.json();
                setStatsData(data);
            } else {
                const err = await res.json().catch(() => ({}));
                console.error('Failed to fetch quota stats:', err);
            }
        } catch (e) {
            console.error(e);
        } finally {
            setLoadingStats(false);
        }
    };

    useEffect(() => {
        void fetchData();
    }, [appId]);

    useEffect(() => {
        if (appData?.use_agent_limit) {
            fetchStats();
        }
    }, [appData]);

    const handleSave = async () => {
        if (!appData) return;
        const res = await authFetch(`/admin/apps/${appId}`, {
            method: 'PUT',
            body: JSON.stringify({
                app_name: displayName,
                callback_url: callbackUrl,
                allow_cn_callback: allowCnCallback,
                use_agent_limit: useAgentLimit
            })
        });
        if (res.ok) {
            toast('Saved.');
            setSavedCheck(({ revision }) => ({ appId: appData.app_id, revision: revision + 1 }));
            fetchData();
        } else {
            toast.error('Failed to save');
        }
    };

    const chartData = useMemo(() => {
        if (!statsData) return { data: [], userIds: [] };
        // SQL API returns: { data: [ {day: "2024-03-01", uuid: "...", total_tokens: 123} ] }
        const rows: { day: string; uuid: string; total_tokens: number }[] = statsData?.data || [];

        // Group by Day (day from SQL is already YYYY-MM-DD in UTC; shift to UTC+8 means
        // events before 00:00 UTC will appear on the previous day in UTC+8. For simplicity
        // we use the day as returned since it already reflects per-day aggregation.)
        const grouped: Record<string, Record<string, any>> = {};
        const uids = new Set<string>();

        rows.forEach((row) => {
            const uuid = row.uuid || 'unknown';
            if (selectedUser !== 'all' && uuid !== selectedUser) return;

            uids.add(uuid);
            const dateKey = row.day; // "YYYY-MM-DD"

            if (!grouped[dateKey]) grouped[dateKey] = { date: dateKey };
            grouped[dateKey][uuid] = (grouped[dateKey][uuid] || 0) + (row.total_tokens || 0);
        });

        const arr = Object.values(grouped).sort((a, b) => (a.date as string).localeCompare(b.date as string));

        return { data: arr, userIds: Array.from(uids) };
    }, [statsData, selectedUser]);

    const stateCard = (title: string, body: React.ReactNode) => <main className="app-details-state" data-theme={theme}>
        <section className="panel" style={{ maxWidth: 520, margin: '12vh auto', padding: 28 }} aria-live="polite">
            <h1 style={{ fontSize: 'var(--text-xl)', marginBottom: 8 }}>{title}</h1>
            <div className="subtle-text">{body}</div>
        </section>
    </main>;
    if (denied) return stateCard('Administrators only', <>App configuration is available to Aryuki Account administrators. <a className="text-link" href={`/login?return_to=${encodeURIComponent(location.pathname)}`}>Sign in as an administrator</a> or <a className="text-link" href="/user">go to your account</a>.</>);
    if (loading) return stateCard('Loading App…', <div className="skeleton" style={{ height: 80 }} aria-hidden="true" />);
    if (!appData) return stateCard('App not found', <>No App is registered with the ID <code>{appId}</code>. <a className="text-link" href="/dash?tab=apps">Back to Applications</a></>);

    const useLimit = appData.use_agent_limit === 1;
    const legacy = appData.app_version === 'legacy';

    // Add random colors for chart lines
    const colors = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)', 'var(--chart-6)'];

    return (
        <div data-theme={theme} className="dashboard-theme app-details-page min-h-screen bg-[var(--bg)] text-[var(--text-primary)] p-4 md:p-8 lg:p-12 overflow-y-auto w-full relative">
            <div className="max-w-6xl mx-auto relative z-10 space-y-8">
                <button type="button" onClick={() => navigate('/dash?tab=apps')} className="text-link inline-flex items-center gap-2">
                    <ArrowLeft className="w-5 h-5" aria-hidden="true" /> Back to Applications
                </button>

                <header className="ui-card p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
                    <div>
                        <h1 className="text-3xl font-semibold text-[var(--text-primary)]">
                            App Configuration
                        </h1>
                        <p className="mt-2 flex flex-wrap items-center gap-2 text-[var(--text-secondary)]">
                            <span>{appData.app_name}</span><span>·</span>
                            <span>App ID <code className="text-[var(--text-primary)]">{appData.app_id}</code></span>
                            <span>· {legacy ? 'Legacy' : 'V2'} · {appData.status}</span>
                            {useAgentLimit && <span className="bg-purple-500/20 text-purple-300 px-2 py-0.5 rounded text-xs">Agent Limit Enabled</span>}
                        </p>
                    </div>
                    {legacy && <motion.button
                        whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }}
                        onClick={handleSave}
                        className="flex items-center gap-2 px-6 py-3 bg-purple-600 hover:bg-purple-500 text-white rounded-xl shadow-lg transition-all"
                    >
                        <Save className="w-5 h-5" /> Save Changes
                    </motion.button>}
                </header>

                {/* Edit Form */}
                {legacy && <div className="ui-card p-6 xl:p-8">
                    <h2 className="text-xl font-semibold mb-6 flex items-center gap-2"><Settings className="w-5 h-5 text-[var(--primary)]" /> App Details</h2>
                    <div className="grid md:grid-cols-2 gap-6">
                        <div>
                            <label htmlFor="legacy-app-name" className="block text-sm font-medium text-[var(--text-secondary)] mb-2">Display Name</label>
                            <input
                                id="legacy-app-name"
                                type="text"
                                value={displayName}
                                onChange={e => setDisplayName(e.target.value)}
                                className="ui-input w-full px-4 py-3"
                            />
                        </div>
                        <div>
                            <label htmlFor="legacy-app-callback" className="block text-sm font-medium text-[var(--text-secondary)] mb-2">Callback URL</label>
                            <input
                                id="legacy-app-callback"
                                type="url"
                                value={callbackUrl}
                                onChange={e => setCallbackUrl(e.target.value)}
                                className="ui-input w-full px-4 py-3"
                            />
                        </div>
                        <div className="settings-card md:col-span-2" style={{ boxShadow: 'none' }}>
                            <CnCallbackSwitch id="app-detail-cn-callback" checked={allowCnCallback} callbackUrl={callbackUrl} onChange={setAllowCnCallback} />
                            <label className="settings-row">
                                <span className="settings-row-copy">
                                    <span className="settings-row-title">Enable Agent Limits</span>
                                    <span className="settings-row-hint">Apply the existing Legacy request and token limits.</span>
                                </span>
                                <input type="checkbox" role="switch" checked={useAgentLimit} onChange={e => setUseAgentLimit(e.target.checked)} />
                            </label>
                        </div>
                    </div>
                </div>}

                <div id="app-version">
                    <AppVersionForm key={appData.app_id + appData.app_version} existing={appData} onChanged={()=>void fetchData()} />
                </div>
                <div id="app-integration-check">
                    <AppIntegrationCheck key={appData.app_id} appId={appData.app_id}
                        savedRevision={savedCheck.appId === appData.app_id ? savedCheck.revision : 0} />
                </div>

                {useAgentLimit && (
                    <>
                        {/* Chart Section */}
                        <div className="bg-white/5 backdrop-blur-lg border border-white/10 p-6 xl:p-8 rounded-3xl">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between mb-8 gap-4">
                                <div><h2 className="text-xl font-semibold flex items-center gap-2"><Activity className="w-5 h-5 text-emerald-400" /> Agent Usage Monitor (Tokens)</h2><p className="mt-1 text-xs text-white/50">RPM: requests/min · RPD: requests/day · daily tokens: raw. Blank = unlimited; 0 = no usage.</p></div>

                                <div className="flex items-center gap-3">
                                    <span className="text-sm text-white/50">Filter user:</span>
                                    <select
                                        className="bg-black/30 border border-white/10 text-white rounded-lg px-3 py-2 outline-none focus:ring-2 focus:ring-emerald-500"
                                        value={selectedUser}
                                        onChange={(e) => setSelectedUser(e.target.value)}
                                    >
                                        <option value="all">All Users</option>
                                        {users.map((u: any) => (
                                            <option key={u.uuid} value={u.uuid}>{u.name} (@{u.username})</option>
                                        ))}
                                        <option value="admin">Admin</option>
                                    </select>
                                </div>
                            </div>

                            {loadingStats ? (
                                <div className="h-72 flex items-center justify-center text-white/50 animate-pulse">Loading chart data...</div>
                            ) : chartData.data.length === 0 ? (
                                <div className="h-72 flex items-center justify-center text-white/50 bg-black/20 rounded-xl border border-white/5">No usage data found for this app.</div>
                            ) : (
                                <div className="h-80 w-full mt-4">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <LineChart data={chartData.data}>
                                            <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
                                            <XAxis dataKey="date" stroke="var(--border-strong)" tick={{ fill: 'var(--text-3)', fontSize: 12 }} tickMargin={12} />
                                            <YAxis stroke="var(--border-strong)" tick={{ fill: 'var(--text-3)', fontSize: 12 }} tickMargin={12} />
                                            <RechartsTooltip
                                                contentStyle={{ backgroundColor: 'var(--surface-raised)', borderColor: 'var(--border)', borderRadius: '10px', color: 'var(--text)' }}
                                                itemStyle={{ color: '#fff' }}
                                            />
                                            <Legend wrapperStyle={{ paddingTop: '20px' }} />

                                            {selectedUser === 'all' ? (
                                                chartData.userIds.map((uid, idx) => {
                                                    const uObj = users.find((u: any) => u.uuid === uid);
                                                    const name = uid === 'admin' ? 'Admin' : uObj ? uObj.name : uid;
                                                    return <Line key={uid} type="monotone" dataKey={uid} name={name} stroke={colors[idx % colors.length]} strokeWidth={3} dot={{ r: 4, strokeWidth: 2 }} activeDot={{ r: 6 }} />
                                                })
                                            ) : (
                                                <Line type="monotone" dataKey={selectedUser} name={selectedUser === 'admin' ? 'Admin' : users.find((u: any) => u.uuid === selectedUser)?.name || selectedUser} stroke="var(--chart-1)" strokeWidth={2} dot={{ r: 4, strokeWidth: 2 }} activeDot={{ r: 6 }} />
                                            )}
                                        </LineChart>
                                    </ResponsiveContainer>
                                </div>
                            )}
                        </div>

                        {/* User Limits Grid */}
                        <div className="bg-white/5 backdrop-blur-lg border border-white/10 p-6 xl:p-8 rounded-3xl">
                            <h2 className="text-xl font-semibold mb-6 flex items-center gap-2"><User className="w-5 h-5 text-blue-400" /> Remaining Tokens</h2>

                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                                {/* Admin is always UNLIMITED */}
                                <div className="bg-black/30 border border-white/5 p-5 rounded-2xl flex justify-between items-center group hover:border-blue-500/30 transition-colors">
                                    <div>
                                        <div className="font-semibold text-white">Admin</div>
                                        <div className="text-xs text-white/40 mt-1">@admin</div>
                                    </div>
                                    <div className="text-xl font-bold text-emerald-400 drop-shadow-[0_0_10px_rgba(16,185,129,0.5)]">
                                        Unlimited
                                    </div>
                                </div>

                                {permissions.map((p: any) => {
                                    const u = users.find((u: any) => u.uuid === p.uuid);
                                    if (!u) return null;

                                    const remainingTokens = p.daily_token_limit != null
                                        ? Math.max(0, p.daily_token_limit - (p.used_tokens_today || 0))
                                        : 'Unlimited';

                                    return (
                                        <div key={p.uuid} className="bg-black/30 border border-white/5 p-5 rounded-2xl flex justify-between items-center group hover:border-blue-500/30 transition-colors">
                                            <div>
                                                <div className="font-semibold text-white truncate max-w-[120px]">{u.name}</div>
                                                <div className="text-xs text-white/40 mt-1 truncate max-w-[120px]">@{u.username}</div>
                                            </div>
                                            <div className="text-right">
                                                <div className={`text-xl font-bold ${typeof remainingTokens === 'number' && remainingTokens === 0 ? 'text-red-400' : 'text-blue-300'}`}>
                                                    {remainingTokens}
                                                </div>
                                                {typeof remainingTokens === 'number' && <div className="text-[10px] text-white/30 uppercase tracking-wide">Left Today</div>}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>

                            {permissions.length === 0 && (
                                <div className="text-center py-6 text-white/40 text-sm">No regular users have permission to use this app yet.</div>
                            )}
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}
