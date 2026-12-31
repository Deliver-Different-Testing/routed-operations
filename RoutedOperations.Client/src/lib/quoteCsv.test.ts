import { describe, expect, it } from 'vitest';
import { analyseQuoteCsvHeader, parseQuoteCsv } from './quoteCsv';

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

describe('parseQuoteCsv header matching', () => {
  it('ignores spaces, underscores and case in header names', () => {
    const rows = parseQuoteCsv('To Address,To_Suburb,to postcode,To Contact\n5 Smith St,Darwin,0800,Front desk');
    expect(rows[0]).toMatchObject({
      toAddress: '5 Smith St', toSuburb: 'Darwin', toPostCode: '0800', toContact: 'Front desk',
    });
  });

  it('ignores a leading byte-order mark on the first header', () => {
    const rows = parseQuoteCsv('\uFEFFTo Address,Items\n5 Smith St,2');
    expect(rows[0].toAddress).toBe('5 Smith St');
    expect(rows[0].items).toBe(2);
  });

  it('uses To City when the suburb cell is blank, and Suburb wins when both are filled', () => {
    const rows = parseQuoteCsv('To Suburb,To City\n,Darwin\nParap,Darwin');
    expect(rows[0].toSuburb).toBe('Darwin');
    expect(rows[1].toSuburb).toBe('Parap');
  });

  it('reads To Zip and From Zip Code as the postcode', () => {
    const rows = parseQuoteCsv('To Zip,From Zip Code\n10001,07030');
    expect(rows[0].toPostCode).toBe('10001');
    expect(rows[0].fromPostCode).toBe('07030');
  });
});

describe('analyseQuoteCsvHeader', () => {
  const georgeHeader =
    'Job Number,Box code,To Contact,To Address,To Suburb,To Postcode,To City,Delivery instructions,delivery date,Items,Notes,Phone\n' +
    'J1,B1,Front desk,5 Smith St,Darwin,0800,Darwin,,,1,,';

  it('lists the From fields as missing and the unknown columns as not recognised', () => {
    const r = analyseQuoteCsvHeader(georgeHeader, false);
    expect(r.missingRequired).toEqual(['From address', 'From suburb', 'From postcode']);
    expect(r.unrecognised).toEqual(['Job Number', 'Box code', 'Delivery instructions', 'delivery date', 'Notes', 'Phone']);
  });

  it('reports nothing missing for a full NZ/AU header', () => {
    const r = analyseQuoteCsvHeader('From Address,From Suburb,From Postcode,To Address,To City,To Postcode\nx', false);
    expect(r).toEqual({ unrecognised: [], missingRequired: [] });
  });

  it('requires state only for a US tenant, with US field names', () => {
    const header = 'From Address,From City,From Zip,To Address,To City,To Zip\nx';
    expect(analyseQuoteCsvHeader(header, false).missingRequired).toEqual([]);
    expect(analyseQuoteCsvHeader(header, true).missingRequired).toEqual(['From state', 'To state']);
    expect(analyseQuoteCsvHeader('To Address\nx', true).missingRequired).toEqual([
      'From address', 'From city', 'From ZIP', 'From state', 'To city', 'To ZIP', 'To state',
    ]);
  });

  it('returns two empty lists for empty text', () => {
    expect(analyseQuoteCsvHeader('  ', true)).toEqual({ unrecognised: [], missingRequired: [] });
  });
});

