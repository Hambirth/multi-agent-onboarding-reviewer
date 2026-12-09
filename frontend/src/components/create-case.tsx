import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { onboardingCaseInputSchema } from '@onboarding/shared';
import type { OnboardingCase, OnboardingCaseInput } from '@onboarding/shared';
import { api, messageFor } from '../api';
import { Notice } from '../ui';

const address = { line1: '10 Fictional Example Way', city: 'Example City', postalCode: '00000', country: 'US' };
const example: OnboardingCaseInput = {
  customer: { fullName: 'Jordan Example', email: 'jordan@example.test' },
  identity: { fullName: 'Jordan Example', dateOfBirth: '1992-03-15', documentNumber: 'SYNTH-ID-JORDAN', issuingCountry: 'US' },
  address,
  occupation: { kind: 'EMPLOYMENT', employer: 'Fictional Example Works', jobTitle: 'Analyst' },
  documents: [
    { kind: 'IDENTITY', reference: 'SYNTH-IDENTITY-JORDAN', expiresOn: '2099-03-15', claims: { fullName: 'Jordan Example', dateOfBirth: '1992-03-15' } },
    { kind: 'PROOF_OF_ADDRESS', reference: 'SYNTH-ADDRESS-JORDAN', expiresOn: '2099-03-15', claims: { address } },
    { kind: 'SOURCE_OF_FUNDS', reference: 'SYNTH-FUNDS-JORDAN', expiresOn: null, claims: { sourceOfFundsCategory: 'SALARY' } },
  ],
  sourceOfFunds: { category: 'SALARY', description: 'Synthetic payroll records.' },
  syntheticScreening: { pep: 'NO_INDICATOR', sanctions: 'NO_MATCH' },
};

export function CreateCaseDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (entry: OnboardingCase) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const lock = useRef(false);
  const [input, setInput] = useState(JSON.stringify(example, null, 2));
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  async function loadFile(file?: File) {
    if (!file) return;
    try {
      if (file.size > 100_000) throw new Error('Choose a JSON file smaller than 100 KB.');
      setInput(await file.text());
      setErrors([]);
    } catch (error) {
      setErrors([messageFor(error)]);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current) return;

    let value: unknown;
    try {
      value = JSON.parse(input);
    } catch {
      setErrors(['Enter valid JSON before creating the case.']);
      return;
    }
    const parsed = onboardingCaseInputSchema.safeParse(value);
    if (!parsed.success) {
      setErrors(parsed.error.issues.map((issue) => `${issue.path.map(String).join('.') || 'Case'}: ${issue.message}`));
      return;
    }

    lock.current = true;
    setSaving(true);
    setErrors([]);
    try {
      onCreated(await api.createCase(parsed.data));
    } catch (error) {
      setErrors([messageFor(error)]);
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }

  return (
    <dialog className="create-dialog" ref={dialog} aria-labelledby="create-case-heading" onCancel={(event) => {
      event.preventDefault();
      if (!lock.current) onClose();
    }}>
      <form onSubmit={(event) => void submit(event)}>
        <header className="dialog-header"><div><h2 id="create-case-heading">Create synthetic case</h2><p>Edit the sample JSON or upload your own synthetic data.</p></div>
          <button type="button" className="icon-button" aria-label="Close" disabled={saving} onClick={onClose}>×</button>
        </header>
        <label className="file-label">Upload JSON<input type="file" accept=".json,application/json" disabled={saving} onChange={(event) => void loadFile(event.target.files?.[0])} /></label>
        <label className="field-label" htmlFor="case-json">Case JSON</label>
        <textarea id="case-json" className="json-input" value={input} spellCheck={false} disabled={saving} onChange={(event) => setInput(event.target.value)} />
        {errors.length > 0 && <Notice kind="error"><ul>{errors.map((error, index) => <li key={index}>{error}</li>)}</ul></Notice>}
        <footer className="dialog-actions"><button type="button" className="button secondary" disabled={saving} onClick={onClose}>Cancel</button><button className="button primary" disabled={saving}>{saving ? 'Creating…' : 'Create case'}</button></footer>
      </form>
    </dialog>
  );
}
