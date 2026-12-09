import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPrivacyRequestRecord,
  JURISDICTION_SPECS,
  parseMinimizedReceipts,
  toMinimizedPrivacyReceipt,
  validatePrivacyRequestInput,
} from './privacyRequests';

test('privacyRequests (India DPDP Act, US CCPA/CPRA, EU GDPR & Global compliance)', async (t) => {
  await t.test('validates required fields and India Section 14 nominee requirements', () => {
    const invalid = validatePrivacyRequestInput({
      jurisdiction: 'india',
      requestType: 'nominate_representative',
      fullName: 'A',
      email: 'invalid-email',
      details: 'short',
      verifiedIdentity: false,
    });
    assert.equal(invalid.valid, false);
    assert.equal(invalid.errors.length, 5);

    const validIndiaNominee = validatePrivacyRequestInput({
      jurisdiction: 'india',
      requestType: 'nominate_representative',
      fullName: 'Aarav Sharma',
      email: 'aarav@example.in',
      details: 'Nominating representative under Section 14 of the DPDP Act 2023.',
      nomineeName: 'Priya Sharma',
      nomineeContact: 'priya@example.in',
      verifiedIdentity: true,
    });
    assert.equal(validIndiaNominee.valid, true);
    assert.equal(validIndiaNominee.errors.length, 0);
  });

  await t.test('calculates statutory 24h acknowledgement and 15-day resolution SLA for India DPDP / IT Rules', () => {
    const fixedNow = new Date('2026-11-13T12:00:00.000Z');
    const record = createPrivacyRequestRecord(
      {
        jurisdiction: 'india',
        requestType: 'grievance_redressal',
        fullName: 'Aarav Sharma',
        email: 'aarav@example.in',
        stateOrRegion: 'Maharashtra, India',
        details: 'Requesting formal access summary and grievance verification under DPDP Act.',
        verifiedIdentity: true,
      },
      fixedNow
    );

    assert.match(record.ticketId, /^FS-DPDP-2026-[A-Z0-9]{6}$/);
    assert.equal(record.ackDueBy, '2026-11-14T12:00:00.000Z'); // +24h per IT Rules 2021
    assert.equal(record.resolutionDueBy, '2026-11-28T12:00:00.000Z'); // +15 days per IT Rules / DPDP
    assert.ok(record.applicableLaw.includes('Digital Personal Data Protection Act, 2023'));
  });

  await t.test('calculates statutory 45-day resolution window for US CCPA/CPRA requests', () => {
    const fixedNow = new Date('2026-11-01T00:00:00.000Z');
    const record = createPrivacyRequestRecord(
      {
        jurisdiction: 'usa',
        requestType: 'do_not_sell_share',
        fullName: 'Jane Doe',
        email: 'jane@example.com',
        stateOrRegion: 'California, USA',
        details: 'Confirming Do Not Sell or Share My Personal Information under CCPA/CPRA.',
        verifiedIdentity: true,
      },
      fixedNow
    );

    assert.match(record.ticketId, /^FS-USPRIV-2026-[A-Z0-9]{6}$/);
    assert.equal(record.resolutionDueBy, '2026-12-16T00:00:00.000Z'); // +45 days per CCPA
    assert.equal(JURISDICTION_SPECS.usa.resolutionDays, 45);
  });

  await t.test('strips all PII when creating minimized sessionStorage receipts and sanitizes stored JSON', () => {
    const fixedNow = new Date('2026-11-15T10:00:00.000Z');
    const fullRecord = createPrivacyRequestRecord(
      {
        jurisdiction: 'india',
        requestType: 'nominate_representative',
        fullName: 'Aarav Sharma',
        email: 'aarav.private@example.in',
        stateOrRegion: 'Maharashtra, India',
        details: 'Sensitive personal details that must never enter persistent browser storage.',
        nomineeName: 'Priya Sharma',
        nomineeContact: 'priya.private@example.in',
        verifiedIdentity: true,
      },
      fixedNow
    );

    const minimized = toMinimizedPrivacyReceipt(fullRecord);
    assert.equal(minimized.ticketId, fullRecord.ticketId);
    assert.equal(minimized.jurisdiction, 'india');
    assert.equal(minimized.requestType, 'nominate_representative');
    assert.equal(minimized.ackDueBy, fullRecord.ackDueBy);
    assert.equal(minimized.resolutionDueBy, fullRecord.resolutionDueBy);

    const serialized = JSON.stringify(minimized);
    assert.ok(!serialized.includes('Aarav Sharma'));
    assert.ok(!serialized.includes('aarav.private@example.in'));
    assert.ok(!serialized.includes('Priya Sharma'));
    assert.ok(!serialized.includes('priya.private@example.in'));
    assert.ok(!serialized.includes('Maharashtra'));
    assert.ok(!serialized.includes('Sensitive personal details'));

    // Parsing rejects malformed items and strips any unexpected PII properties
    const rawWithTamperedPii = JSON.stringify([
      { ...minimized, email: 'injected@example.com', fullName: 'Injected Name' },
      { ticketId: 'bad', jurisdiction: 'mars' },
    ]);
    const parsed = parseMinimizedReceipts(rawWithTamperedPii);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].ticketId, minimized.ticketId);
    assert.equal('email' in parsed[0], false);
    assert.equal('fullName' in parsed[0], false);
    assert.deepEqual(parseMinimizedReceipts('{not-json'), []);
  });

  await t.test('generates a valid PDF 1.4 portability report with local storage keys and saved bookmarks', async () => {
    const { buildPrivacyExportPdfBytes } = await import('./privacyPdfExport');
    const bytes = buildPrivacyExportPdfBytes({
      exportedAtIso: '2026-12-09T14:30:00.000Z',
      selectedJurisdictionLabel: JURISDICTION_SPECS.india.name,
      browserGpcDetected: true,
      localKeys: [
        {
          key: 'freestack-saved-offers-v1',
          storage: 'localStorage',
          present: true,
          valuePreview: '2 entries',
          purpose: 'Stores bookmarked offer slugs locally.',
        },
      ],
      savedOfferSlugs: ['cloudflare-workers', 'supabase-free-tier'],
    });

    assert.ok(bytes instanceof Uint8Array);
    const text = new TextDecoder('latin1').decode(bytes);
    assert.ok(text.startsWith('%PDF-1.4\n'), 'PDF must start with %PDF-1.4 header');
    assert.ok(text.includes('xref\n'), 'PDF must contain an xref table');
    assert.ok(text.trimEnd().endsWith('%%EOF'), 'PDF must end with %%EOF marker');
    assert.ok(text.includes('freestack-saved-offers-v1'));
    assert.ok(text.includes('cloudflare-workers'));
    assert.ok(text.includes('Opt-Out Enforced'));
  });
});

