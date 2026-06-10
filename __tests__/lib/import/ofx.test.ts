import { looksLikeOfx, parseOfx } from "@/lib/import/ofx";

const SGML_OFX = `OFXHEADER:100
DATA:OFXSGML
VERSION:102
SECURITY:NONE
ENCODING:USASCII

<OFX>
<BANKMSGSRSV1>
<STMTTRNRS>
<STMTRS>
<BANKTRANLIST>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20240115120000[0:GMT]
<TRNAMT>-42.50
<FITID>2024011501
<NAME>STARBUCKS #1234
</STMTTRN>
<STMTTRN>
<TRNTYPE>CREDIT
<DTPOSTED>20240116
<TRNAMT>1500.00
<FITID>2024011602
<NAME>ACME PAYROLL
<MEMO>Direct deposit
</STMTTRN>
</BANKTRANLIST>
</STMTRS>
</STMTTRNRS>
</BANKMSGSRSV1>
</OFX>`;

const XML_OFX = `<?xml version="1.0" encoding="UTF-8"?>
<?OFX OFXHEADER="200" VERSION="211"?>
<OFX>
  <CREDITCARDMSGSRSV1>
    <CCSTMTTRNRS>
      <CCSTMTRS>
        <BANKTRANLIST>
          <STMTTRN>
            <TRNTYPE>DEBIT</TRNTYPE>
            <DTPOSTED>20240201080000.000[-5:EST]</DTPOSTED>
            <TRNAMT>-19.99</TRNAMT>
            <FITID>cc-1</FITID>
            <NAME>NETFLIX &amp; CO</NAME>
          </STMTTRN>
        </BANKTRANLIST>
      </CCSTMTRS>
    </CCSTMTTRNRS>
  </CREDITCARDMSGSRSV1>
</OFX>`;

describe("looksLikeOfx", () => {
  it("detects SGML and XML OFX", () => {
    expect(looksLikeOfx(SGML_OFX)).toBe(true);
    expect(looksLikeOfx(XML_OFX)).toBe(true);
  });

  it("rejects CSV", () => {
    expect(looksLikeOfx("Date,Description,Amount\n2024-01-15,Coffee,4.50")).toBe(false);
  });
});

describe("parseOfx", () => {
  it("parses SGML (OFX 1.x) transactions with the OFX sign convention", () => {
    const rows = parseOfx(SGML_OFX);
    expect(rows).toEqual([
      { date: "2024-01-15", name: "STARBUCKS #1234", amount: "42.50", is_income: false },
      { date: "2024-01-16", name: "ACME PAYROLL", amount: "1500.00", is_income: true },
    ]);
  });

  it("parses XML (OFX 2.x) transactions and decodes entities", () => {
    const rows = parseOfx(XML_OFX);
    expect(rows).toEqual([
      { date: "2024-02-01", name: "NETFLIX & CO", amount: "19.99", is_income: false },
    ]);
  });

  it("dedups repeated FITIDs within one file", () => {
    const doubled = SGML_OFX.replace(
      "</BANKTRANLIST>",
      `<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20240115
<TRNAMT>-42.50
<FITID>2024011501
<NAME>STARBUCKS #1234
</STMTTRN>
</BANKTRANLIST>`,
    );
    expect(parseOfx(doubled)).toHaveLength(2);
  });

  it("falls back to MEMO when NAME is missing and skips unusable rows", () => {
    const doc = `<OFX><STMTTRN>
<DTPOSTED>20240301
<TRNAMT>-5.00
<MEMO>Vending machine
</STMTTRN><STMTTRN>
<DTPOSTED>20240302
<TRNAMT>0.00
<NAME>Zero amount skipped
</STMTTRN><STMTTRN>
<DTPOSTED>not-a-date
<TRNAMT>-1.00
<NAME>Bad date skipped
</STMTTRN></OFX>`;
    expect(parseOfx(doc)).toEqual([
      { date: "2024-03-01", name: "Vending machine", amount: "5.00", is_income: false },
    ]);
  });

  it("handles European decimal commas", () => {
    const doc = `<OFX><STMTTRN>
<DTPOSTED>20240401
<TRNAMT>-1234,56
<NAME>Comma decimal
</STMTTRN></OFX>`;
    expect(parseOfx(doc)).toEqual([
      { date: "2024-04-01", name: "Comma decimal", amount: "1234.56", is_income: false },
    ]);
  });
});
