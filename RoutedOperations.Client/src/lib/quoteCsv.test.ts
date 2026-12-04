import { describe, expect, it } from 'vitest';
import { parseQuoteCsv } from './quoteCsv';

describe('parseQuoteCsv', () => {
  it('keeps postcodes as text, never stripping the leading zero', () => {
    const rows = parseQuoteCsv('FromPostCode,ToPostCode\n2000,0800\n0200,3000');
    expect(rows[0].fromPostCode).toBe('2000');
    expect(rows[0].toPostCode).toBe('0800');
    expect(rows[1].fromPostCode).toBe('0200');
  });

  it('does not pad short postcodes', () => {
    const rows = parseQuoteCsv('ToPostCode\n800');
    expect(rows[0].toPostCode).toBe('800');
  });

  it('maps the optional address columns by header name, case-insensitively', () => {
    const rows = parseQuoteCsv(
      'toaddress,TOSUBURB,ToState,ToCompany,ToContact,Items,Reference,FromSuburb,FromState\n' +
      '"1 Main St, Unit 2",Parramatta,NSW,Acme,Bob,3,PO-9,Sydney,NSW');
    expect(rows[0]).toMatchObject({
      toAddress: '1 Main St, Unit 2',
      toSuburb: 'Parramatta',
      toState: 'NSW',
      toCompany: 'Acme',
      toContact: 'Bob',
      items: 3,
      reference: 'PO-9',
      fromSuburb: 'Sydney',
      fromState: 'NSW',
    });
  });

  it('leaves optional fields null when the column is absent', () => {
    const rows = parseQuoteCsv('Customer,ToAddress\nAcme,1 Main St');
    expect(rows[0].toSuburb).toBeNull();
    expect(rows[0].items).toBeNull();
    expect(rows[0].fromPostCode).toBeNull();
  });

  it('still parses weight, time and pickup flag', () => {
    const rows = parseQuoteCsv('WeightKg,WindowStart,IsPickup\n2.5,09:00,yes');
    expect(rows[0]).toMatchObject({ weightKg: 2.5, windowStart: '09:00:00', isPickup: true });
  });

  it('returns no rows for empty text', () => {
    expect(parseQuoteCsv('  ')).toEqual([]);
  });
});
