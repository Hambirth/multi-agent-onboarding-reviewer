import { useState } from 'react';
import type { OnboardingCase, WorkflowSummary } from '@onboarding/shared';
import { Badge, Fields, formatLabel, Glyph, initials, Notice } from '../ui';

interface CaseQueueProps {
  cases: OnboardingCase[];
  selectedId?: string;
  workflows: Record<string, WorkflowSummary | undefined>;
  loading: boolean;
  disabled: boolean;
  error: string;
  onSelect: (id: string) => void;
  onReload: () => void;
}

export function hasScreeningFlag(entry: OnboardingCase): boolean {
  return entry.syntheticScreening.pep === 'INDICATOR' || entry.syntheticScreening.sanctions === 'POTENTIAL_MATCH';
}

export function CaseQueue({ cases, selectedId, workflows, loading, disabled, error, onSelect, onReload }: CaseQueueProps) {
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const matching = cases.filter(({ customer, id }) =>
    [customer.fullName, customer.email, id].some((value) => value.toLowerCase().includes(term)));

  return (
    <section className="panel queue" aria-labelledby="case-queue-title">
      <div className="queue-top">
        <div className="section-heading"><h2 id="case-queue-title">Case queue</h2><span className="count">{cases.length}</span></div>
        <label className="search"><Glyph>⌕</Glyph><input type="search" aria-label="Search cases" placeholder="Search cases…" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      </div>
      {loading && <p className="queue-message" role="status">Loading synthetic cases…</p>}
      {error && <div className="queue-message"><Notice kind="error">{error}</Notice><button className="button secondary" onClick={onReload}>Retry loading</button></div>}
      {!loading && !error && matching.length === 0 && <p className="queue-message">{query ? 'No matching cases.' : 'No cases yet. Create a synthetic case to begin.'}</p>}
      <ul className="case-list">
        {matching.map((entry, index) => {
          const workflow = workflows[entry.id];
          return (
            <li key={entry.id}>
              <button className={`case-row ${entry.id === selectedId ? 'selected' : ''}`} aria-pressed={entry.id === selectedId} disabled={disabled} onClick={() => onSelect(entry.id)}>
                <span className={`avatar avatar-${index % 5}`}>{initials(entry.customer.fullName)}</span>
                <span className="case-row-text"><strong>{entry.customer.fullName}</strong><span>{entry.customer.email}</span>
                  {workflow ? <Badge value={workflow.state} /> : hasScreeningFlag(entry) && <Badge value="MEDIUM" label={entry.syntheticScreening.sanctions === 'POTENTIAL_MATCH' ? 'Sanctions flag' : 'PEP flag'} />}
                </span>
                <span className="case-chevron" aria-hidden="true">›</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function CaseDetails({ entry }: { entry: OnboardingCase }) {
  const { customer, identity, address, occupation, syntheticScreening, sourceOfFunds, documents } = entry;
  const employment: [string, string][] = occupation.kind === 'EMPLOYMENT'
    ? [['Employer', occupation.employer], ['Role', occupation.jobTitle]]
    : occupation.kind === 'COMPANY'
      ? [['Company', occupation.companyName], ['Registration number', occupation.registrationNumber]]
      : [['Occupation', occupation.description]];

  return (
    <div className="case-details">
      <section className="detail-block">
        <h3>Customer & identity</h3>
        <Fields values={[
          ['Full name', customer.fullName], ['Email address', customer.email],
          ['Name on identity record', identity.fullName], ['Date of birth', identity.dateOfBirth],
          ['Document number', identity.documentNumber], ['Issuing country', identity.issuingCountry],
        ]} />
      </section>
      <section className="detail-block">
        <h3>Address & employment</h3>
        <Fields values={[
          ['Residential address', `${address.line1}, ${address.city}, ${address.postalCode}, ${address.country}`],
          ['Occupation type', formatLabel(occupation.kind)], ...employment,
        ]} />
      </section>
      <section className="detail-block">
        <h3>Funds & synthetic screening</h3>
        <Fields values={[
          ['Source of funds', sourceOfFunds ? formatLabel(sourceOfFunds.category) : 'Missing'],
          ['Funding details', sourceOfFunds?.description ?? '—'],
          ['PEP indicator', <Badge value={syntheticScreening.pep} />],
          ['Sanctions screening', <Badge value={syntheticScreening.sanctions} />],
        ]} />
      </section>
      <section className="detail-block">
        <div className="section-heading"><h3>Supporting documents</h3><span className="count">{documents.length}</span></div>
        {documents.length === 0 && <p className="muted">No supporting documents supplied.</p>}
        {documents.map((document, index) => {
          const claim = document.claims;
          return (
            <details className="document" key={`${document.reference}-${index}`}>
              <summary><span><strong>{formatLabel(document.kind)}</strong><small>{document.reference}</small></span><small>{document.expiresOn ? `Expires ${document.expiresOn}` : 'No expiration date'}</small></summary>
              <Fields values={[
                ['Name claim', claim?.fullName ?? '—'], ['Date of birth claim', claim?.dateOfBirth ?? '—'],
                ['Address claim', claim?.address ? `${claim.address.line1}, ${claim.address.city}, ${claim.address.postalCode}, ${claim.address.country}` : '—'],
                ['Funding claim', claim?.sourceOfFundsCategory ? formatLabel(claim.sourceOfFundsCategory) : '—'],
              ]} />
            </details>
          );
        })}
      </section>
    </div>
  );
}
