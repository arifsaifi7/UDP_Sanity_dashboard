import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Pencil, Plus, Save, Trash2 } from 'lucide-react';
import api from '../../lib/api';
import Modal from '../../components/Modal';

interface Lob {
  id: string;
  name: string;
  value: string;
  flow_code?: string | null;
  position?: number;
}

interface StepName {
  id: string;
  action_id: string;
  name: string;
  position?: number;
}

interface ProcedureOpt {
  id: string;
  name: string;
  enabled?: number | boolean | null;
}

interface Action {
  id: string;
  name: string;
  value: string;
  url_segment?: string | null;
  requires_step?: boolean | number;
  procedure_id?: string | null;
  step_names?: StepName[];
  position?: number;
}

export default function LobsSettings() {
  const [lobs, setLobs] = useState<Lob[]>([]);
  const [actions, setActions] = useState<Action[]>([]);
  const [procedures, setProcedures] = useState<ProcedureOpt[]>([]);
  const [lobForm, setLobForm] = useState<Partial<Lob> | null>(null);
  const [actionForm, setActionForm] = useState<Partial<Action> | null>(null);
  const [stepAction, setStepAction] = useState<Action | null>(null);
  const [stepName, setStepName] = useState('');
  const [stepOrder, setStepOrder] = useState(0);

  const load = async () => {
    const r = await api.get<{ lobs: Lob[]; actions: Action[]; procedures?: ProcedureOpt[] }>('/repush/catalog');
    setLobs(r.data.lobs);
    setActions(r.data.actions);
    setProcedures(r.data.procedures || []);
  };
  useEffect(() => {
    load().catch((e) => toast.error(e.response?.data?.error || e.message));
  }, []);

  const saveLob = async () => {
    if (!lobForm?.name || !lobForm?.value) {
      toast.error('Name and value are required');
      return;
    }
    if (lobForm.id) await api.put(`/repush/lobs/${lobForm.id}`, lobForm);
    else await api.post('/repush/lobs', lobForm);
    toast.success('LOB saved');
    setLobForm(null);
    load();
  };

  const saveAction = async () => {
    if (!actionForm?.name || !actionForm?.value) {
      toast.error('Name and value are required');
      return;
    }
    if (actionForm.id) await api.put(`/repush/actions/${actionForm.id}`, actionForm);
    else await api.post('/repush/actions', actionForm);
    toast.success('Action saved');
    setActionForm(null);
    load();
  };

  return (
    <div className="space-y-4">
      <div className="card p-5">
        <div className="flex items-center justify-between mb-2">
          <div>
            <div className="section-title">LOBs</div>
            <p className="text-xs text-slate-500 mt-1 max-w-3xl">
              The LOB value fills {'{LOB}'}, {'{LOB_LOWER}'} and {'{LOB_UPPER}'} in curl URLs, bodies and headers.
              Flow code plus the action value picks the curl name, for example TELE + UNBARRING becomes TELE_UNBARRING.
            </p>
          </div>
          <button className="btn-primary" onClick={() => setLobForm({ name: '', value: '', position: (lobs.length + 1) * 10 })}>
            <Plus size={14} /> New LOB
          </button>
        </div>
        <table className="data">
          <thead>
            <tr>
              <th>Name</th>
              <th>Value</th>
              <th>Flow code</th>
              <th>#</th>
              <th className="text-right pr-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {lobs.length === 0 && (
              <tr>
                <td colSpan={5} className="text-center text-slate-400 py-6">No LOBs yet.</td>
              </tr>
            )}
            {lobs.map((lob) => (
              <tr key={lob.id}>
                <td className="font-semibold">{lob.name}</td>
                <td className="font-mono text-xs">{lob.value}</td>
                <td className="font-mono text-xs">{lob.flow_code || '—'}</td>
                <td>{lob.position ?? 0}</td>
                <td className="text-right">
                  <button className="btn-secondary" onClick={() => setLobForm(lob)}><Pencil size={12} /> Edit</button>
                  <button className="btn-danger ml-1" onClick={async () => { if (!confirm('Delete this LOB?')) return; await api.delete(`/repush/lobs/${lob.id}`); load(); }}><Trash2 size={12} /> Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card p-5">
        <div className="flex items-center justify-between mb-2">
          <div>
            <div className="section-title">Actions</div>
            <p className="text-xs text-slate-500 mt-1 max-w-3xl">
              The action value fills {'{ACTION}'}, {'{ACTION_LOWER}'} and {'{ACTION_UPPER}'}. URL segment groups
              actions that share a host path, such as barring or unbarring, and fills {'{ACTION_URL}'}, {'{ACTION_URL_LOWER}'} and {'{ACTION_URL_UPPER}'}.
            </p>
          </div>
          <button className="btn-primary" onClick={() => setActionForm({ name: '', value: '', position: (actions.length + 1) * 10 })}>
            <Plus size={14} /> New Action
          </button>
        </div>
        <table className="data">
          <thead>
            <tr>
              <th>Name</th>
              <th>Value</th>
              <th>URL segment</th>
              <th>Steps</th>
              <th>Procedure</th>
              <th>#</th>
              <th className="text-right pr-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {actions.length === 0 && (
              <tr>
                <td colSpan={7} className="text-center text-slate-400 py-6">No actions yet.</td>
              </tr>
            )}
            {actions.map((action) => (
              <tr key={action.id}>
                <td className="font-semibold">{action.name}</td>
                <td className="font-mono text-xs">{action.value}</td>
                <td className="font-mono text-xs">{action.url_segment || '—'}</td>
                <td>
                  {action.requires_step ? (
                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-sky-100 text-sky-700">STEP_NAME</span>
                  ) : (
                    '—'
                  )}
                </td>
                <td className="font-mono text-xs">{procedures.find((item) => item.id === action.procedure_id)?.name || '—'}</td>
                <td>{action.position ?? 0}</td>
                <td className="text-right whitespace-nowrap">
                  {action.requires_step && (
                    <button
                      className="btn-secondary"
                      onClick={() => {
                        setStepAction(action);
                        setStepName('');
                        setStepOrder(((action.step_names?.length || 0) + 1) * 10);
                      }}
                    >
                      Manage Steps
                    </button>
                  )}
                  <button className="btn-secondary ml-1" onClick={() => setActionForm(action)}><Pencil size={12} /> Edit</button>
                  <button className="btn-danger ml-1" onClick={async () => { if (!confirm('Delete this action?')) return; await api.delete(`/repush/actions/${action.id}`); load(); }}><Trash2 size={12} /> Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Modal open={!!lobForm} onClose={() => setLobForm(null)} title={lobForm?.id ? 'Edit LOB' : 'New LOB'}>
        {lobForm && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Name</label>
              <input className="input" value={lobForm.name || ''} onChange={(e) => setLobForm({ ...lobForm, name: e.target.value })} />
            </div>
            <div>
              <label className="label">Value</label>
              <input className="input" value={lobForm.value || ''} onChange={(e) => setLobForm({ ...lobForm, value: e.target.value })} />
            </div>
            <div>
              <label className="label">Flow code</label>
              <input className="input" value={lobForm.flow_code || ''} onChange={(e) => setLobForm({ ...lobForm, flow_code: e.target.value })} />
            </div>
            <div>
              <label className="label">Sort</label>
              <input className="input" type="number" value={lobForm.position ?? 0} onChange={(e) => setLobForm({ ...lobForm, position: Number(e.target.value) })} />
            </div>
            <div className="col-span-2 flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button className="btn-ghost" onClick={() => setLobForm(null)}>Cancel</button>
              <button className="btn-primary" onClick={saveLob}><Save size={14} /> Save</button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={!!actionForm} onClose={() => setActionForm(null)} title={actionForm?.id ? 'Edit Action' : 'New Action'}>
        {actionForm && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Name (shown in the dropdown)</label>
              <input className="input" value={actionForm.name || ''} onChange={(e) => setActionForm({ ...actionForm, name: e.target.value })} />
            </div>
            <div>
              <label className="label">Value (fills {'{ACTION}'})</label>
              <input className="input" value={actionForm.value || ''} onChange={(e) => setActionForm({ ...actionForm, value: e.target.value })} />
            </div>
            <div>
              <label className="label">URL segment (fills {'{ACTION_URL_LOWER}'}; defaults to the value in lowercase)</label>
              <input className="input" placeholder="unbarring" value={actionForm.url_segment || ''} onChange={(e) => setActionForm({ ...actionForm, url_segment: e.target.value })} />
            </div>
            <div>
              <label className="label">Sort order</label>
              <input className="input" type="number" value={actionForm.position ?? 0} onChange={(e) => setActionForm({ ...actionForm, position: Number(e.target.value) })} />
            </div>
            <div className="col-span-2">
              <label className="label">Stored procedure</label>
              <select
                className="input"
                value={actionForm.procedure_id || ''}
                onChange={(e) => setActionForm({ ...actionForm, procedure_id: e.target.value || null })}
              >
                <option value="">— none (match a curl) —</option>
                {procedures.map((item) => (
                  <option key={item.id} value={item.id}>{item.name} (PROC)</option>
                ))}
              </select>
              <p className="text-[11px] text-slate-500 mt-1">
                When this action is selected on Transaction repush, the bound procedure is picked as the flow.
              </p>
            </div>
            <label className="col-span-2 flex items-start gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                className="mt-1"
                checked={!!actionForm.requires_step}
                onChange={(e) => setActionForm({ ...actionForm, requires_step: e.target.checked })}
              />
              <span>Requires a STEP_NAME picker on Transaction repush (for example Move_WF, Move_WF_ARP, Resume_WF).</span>
            </label>
            <div className="col-span-2 flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button className="btn-ghost" onClick={() => setActionForm(null)}>Cancel</button>
              <button className="btn-primary" onClick={saveAction}><Save size={14} /> Save</button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={!!stepAction}
        onClose={() => setStepAction(null)}
        title={stepAction ? `Manage steps · ${stepAction.name}` : 'Manage steps'}
        width="max-w-3xl"
      >
        {stepAction && (
          <div>
            <p className="text-xs text-slate-500 mb-3">
              Step names suggested for <b>{stepAction.value}</b>. On Transaction repush you can still type any
              other name. Use <code>{'{STEP_NAME}'}</code> in the curl URL, body, or headers.
            </p>
            <div className="grid grid-cols-[minmax(0,1fr)_5.5rem_auto] gap-2 mb-3 items-center">
              <input
                className="input min-w-0"
                placeholder="e.g. PRE_BARRING or Event_09axv4I"
                value={stepName}
                onChange={(e) => setStepName(e.target.value)}
              />
              <input
                className="input min-w-0 text-center"
                type="number"
                title="Sort order"
                value={stepOrder}
                onChange={(e) => setStepOrder(Number(e.target.value))}
              />
              <button
                className="btn-primary"
                onClick={async () => {
                  if (!stepName.trim()) {
                    toast.error('Step name is required');
                    return;
                  }
                  await api.post(`/repush/actions/${stepAction.id}/steps`, { name: stepName.trim(), position: stepOrder });
                  setStepName('');
                  const r = await api.get<{ actions: Action[] }>('/repush/catalog');
                  setActions(r.data.actions);
                  const fresh = r.data.actions.find((item) => item.id === stepAction.id) || null;
                  setStepAction(fresh);
                  setStepOrder(((fresh?.step_names?.length || 0) + 1) * 10);
                }}
              >
                <Plus size={14} /> Add
              </button>
            </div>
            <table className="data">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Step name</th>
                  <th className="text-right pr-3"></th>
                </tr>
              </thead>
              <tbody>
                {(stepAction.step_names || []).length === 0 && (
                  <tr>
                    <td colSpan={3} className="text-center text-slate-400 py-4">No step names yet.</td>
                  </tr>
                )}
                {(stepAction.step_names || []).map((step) => (
                  <tr key={step.id}>
                    <td>{step.position ?? 0}</td>
                    <td><span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100">{step.name}</span></td>
                    <td className="text-right">
                      <button
                        className="btn-danger"
                        onClick={async () => {
                          await api.delete(`/repush/actions/${stepAction.id}/steps/${step.id}`);
                          const r = await api.get<{ actions: Action[] }>('/repush/catalog');
                          setActions(r.data.actions);
                          setStepAction(r.data.actions.find((item) => item.id === stepAction.id) || null);
                        }}
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex justify-end mt-3">
              <button className="btn-secondary" onClick={() => setStepAction(null)}>Done</button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
