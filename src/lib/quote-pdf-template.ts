// HTML template for the quotation PDF, matched to the owner's 2026 template
// ("2026 RD INTERLOCK BRICKS QUOTATION Empty12.pdf"): a Tamil page then an
// English page, each one A4 sheet. Rendered to PDF via lib/pdf-render.ts
// (headless Chromium — required for correct Tamil complex-script shaping).
//
// Everything except the customer block, date, item rows, total, QR and
// signature is FIXED text copied word for word from that template (including
// which phrases are bold or red), so it lives here rather than in Settings.
// Coordinates and sizes below are in pt and were measured from the template
// with PyMuPDF; the header/customer block is absolutely positioned (it never
// varies), everything from the item table down flows so any number of rows
// fits.

export type QuoteItemRow = { nameEn: string; nameTa: string; quantity: number; unitPrice: number; total: number };

export type QuotePdfData = {
  factoryName: string;
  addressEn: string;
  addressTa: string;
  phone: string;
  email: string;
  logoDataUrl: string | null;
  number: string;
  dateLabel: string; // "17 / 08 / 2026"
  customerName: string;
  customerPlace: string;
  customerPhone: string;
  items: QuoteItemRow[];
  total: number;
  // The fields below are no longer printed: the owner's template fixes the
  // header, terms, scopes and payment line verbatim (see the constants in
  // page()). Kept so existing callers and the Settings form stay valid.
  termsEn: string[];
  termsTa: string[];
  ourScopeEn: string[];
  ourScopeTa: string[];
  clientScopeEn: string[];
  clientScopeTa: string[];
  paymentLine: string;
  upiQrDataUrl: string | null;
  /** An uploaded signature (Settings.quoteSignatureImage); printed between "For RD INTERLOCK BRICKS" and "Proprietor". */
  signatureImageDataUrl: string | null;
  /** The template's own stamp image (company name + signature + "Proprietor" in one picture), used when no signature is uploaded. */
  signatureStampDataUrl?: string | null;
};

const HEADER_BLUE = "#5AD4E9"; // table header fill, from the template
const TOTAL_BLUE = "#0CC0DF"; // total box fill (also the logo colour)
const RED = "#DE0303";

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const num = (n: number) => n.toLocaleString("en-IN");

function itemRows(items: QuoteItemRow[], lang: "en" | "ta"): string {
  // The template's two rows are 56pt tall; more rows share that budget so a
  // 3-line quotation still fits one sheet. Row height is a MIN in a table, so
  // long names still grow their row rather than clip.
  const rowPt = items.length <= 2 ? 56 : Math.max(30, 112 / items.length);
  return items
    .map((it) => {
      let name: string;
      if (lang === "ta") {
        name = esc(it.nameTa);
      } else {
        // `6" Interlock Bricks(10.5*5*6)` -> dimensions on their own line, as in the template.
        const m = /^(.*?)\s*(\([^()]*\))$/.exec(it.nameEn);
        name = m ? `${esc(m[1])}<br>${esc(m[2])}` : esc(it.nameEn);
      }
      return `
      <tr style="height:${rowPt}pt">
        <td class="item">${name}</td>
        <td class="num">${num(it.quantity)}</td>
        <td class="num">${num(it.unitPrice)}</td>
        <td class="num">${num(it.total)}</td>
      </tr>`;
    })
    .join("");
}

const TERMS_EN = [
  `Delivery of bricks : <b>4 - 5</b> Working Days.`,
  `Mason work will be started after <b>2 - 4</b> days of delivery.`,
  `<span class="red">Full Payment for the Bricks including mason labour should be paid <b>(100%)</b> Before delivery.</span>`,
  `Quotation Valid for <b>7</b> days.`,
  `Once brick Delivered Cannot be taken Back.`,
  `<span class="red">If vehicle access to the basement is faraway &amp; Shifting Bricks to 1st Floor or above Floors will be <b>Extra charges</b> .</span>`,
  `This is an Approximate Quotation , Brick Quantity may vary <b>(+50 or -50)</b> .`,
  `If Any additional load is given to the Interlock brick wall, should be informed before .`,
  `you should permit others to visit your site.`,
  `<span class="red">Office working hours <b>(10 Am To 5.30 Pm).</b></span>`,
  `You should build the pillars together while we construct the compound wall.`,
];
// Bullets drawn red in the English template (the office-hours bullet stays black there).
const TERMS_EN_RED_BULLET = new Set([2, 5]);

const TERMS_TA = [
  `<b>பிரிக்ஸ் டெலிவரி :</b> ஆர்டர் செய்த <b>4 முதல் 5</b> வேலை நாட்களுக்குள்.`,
  `<b>கட்டுமான பணி</b> : பிரிக்ஸ் டெலிவரி செய்யப்பட்ட <b>2 முதல் 4</b> நாட்களுக்குப் பிறகு மேஸ்திரி வேலைகள் தொடங்கப்படும்.`,
  `<b>பணம் செலுத்தும் முறை : <span class="red">பிரிக்ஸ் மற்றும் மேஸ்திரி கூலி உட்பட 100&nbsp;% முழுத் தொகையை டெலிவரிக்கு முன்னதாகவே பணம் செலுத்தப்பட வேண்டும்.</span></b>`,
  `<b>காலாவதி:</b> இந்த மதிப்பீடு வழங்கப்பட்ட தேதியிலிருந்து <b>7 நாட்களுக்கு</b> மட்டும் செல்லுபடியாகும்.`,
  `<b>திரும்பப் பெறுதல்:</b>ஒருமுறை டெலிவரி செய்யப்பட்ட பிரிக்ஸ் எக்காரணம் கொண்டும் திரும்பப் பெறப்பட மாட்டாது.`,
  `<b>கூடுதல் கட்டணங்கள் :</b> அடித்தளத்திற்கு (Basement) வாகனங்கள் செல்ல வழி தூரமாக இருந்தாலோ, அல்லது 1வது மாடி மற்றும் அதற்கு மேற்பட்ட தளங்களுக்கு பிரிக்ஸ் எடுத்துச் செல்ல வேண்டியிருந்தாலோ, அதற்கான கூடுதல் கட்டணம் வசூலிக்கப்படும்<b>.</b>`,
  `இது ஒரு தோராயமான மதிப்பீடு (Quotation), கற்களின் அளவு மாறுபடலாம் <b>(+50 or -50).</b>`,
  `இன்டர்லாக் செங்கல் சுவரில் (Interlock brick wall) ஏதேனும் கூடுதல் சுமை (Load)&nbsp;கொடுப்பதாக இருந்தால், சுமை கொடுப்பதற்கு முன்பே தெரிவிக்க வேண்டும்.`,
  `உங்களது சைட்டை மற்றவர்கள் பார்க்க அனுமதி தர வேண்டும்`,
  `<span class="red">அலுவலக வேலை நேரம் <b>(காலை 10.00 மணி முதல் மாலை 5.30 மணி வரை)</b></span>`,
  `நாங்கள் காம்பவுண்ட் சுவர் கட்டும் பொழுதே, இணைந்து நீங்கள் பில்லரை அமைக்க வேண்டும்.`,
];

const CLIENT_EN = [
  `Basement with Tubelevel.`,
  `Cement&nbsp; -&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; <b>Bags</b>`,
  `<b>M</b>-Sand - 1/4 <b>unit</b>`,
  `Vehicle Access near to the site`,
  `Pillars / Pillars Plastering /Top sill concrete /Gate fixing`,
  `Doors &amp; windows fixing / Tapper plastering / Lintel Beam / Roof`,
  `Food &amp; Accommodation for labour`,
  `Scaffolding inner &amp; outer sides`,
];

// The first two client-scope lines are set larger than the rest in the template.
const CLIENT_TA_BIG = [`சிமெண்ட்&nbsp; -&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; மூட்டை`, `எம் - சாண்ட் -<b>1/4</b>&nbsp; யூனிட்`];
const CLIENT_TA = [
  `அடித்தளம் டியூப்லெவலுடன் இருக்க வேண்டும்.`,
  `உள் மற்றும் வெளிப் பக்கங்களில் சாரக்கட்டு போடுதல்.`,
  `இடத்திற்கு அருகில் வாகனங்கள் வந்து செல்ல வழி இருக்க வேண்டும்.`,
  `தூண்கள் / தூண்களுக்கு பூச்சு வேலை / மேல் மட்ட கான்கிரீட் / கேட்பொருத்துதல்`,
  `கதவுகள் &amp; ஜன்னல்கள் பொருத்துதல்.`,
  `டேப்பர் பிளாஸ்டரிங் (பாந்து அடைத்தல்).`,
  `லிண்டல் பீம் / கூரை போடுதல்.`,
  `தொழிலாளர்களுக்கான உணவு &amp; தங்குமிடம்`,
];

const lis = (items: string[], cls = "", red?: Set<number>) =>
  `<ul class="${cls}">${items.map((t, i) => `<li${red?.has(i) ? ' class="rb"' : ""}>${t}</li>`).join("")}</ul>`;

function signature(d: QuotePdfData): string {
  if (d.signatureImageDataUrl) {
    return `<div class="sign"><div>For RD INTERLOCK BRICKS</div><img src="${d.signatureImageDataUrl}" alt="Signature" /><div>Proprietor</div></div>`;
  }
  if (d.signatureStampDataUrl) {
    return `<div class="sign"><img class="stamp" src="${d.signatureStampDataUrl}" alt="For RD INTERLOCK BRICKS, Proprietor" /></div>`;
  }
  return `<div class="sign"><div>For RD INTERLOCK BRICKS</div><div style="height:30pt"></div><div>Proprietor</div></div>`;
}

function page(d: QuotePdfData, lang: "en" | "ta"): string {
  const t = lang === "ta";
  const logo = d.logoDataUrl ? `<img class="logo" src="${d.logoDataUrl}" alt="" />` : "";
  const qr = d.upiQrDataUrl ? `<img class="qr" src="${d.upiQrDataUrl}" alt="UPI QR" />` : `<div class="qr"></div>`;
  const items = itemRows(d.items, lang);

  if (t) {
    return `
  <section class="page ta">
    ${logo}
    <div class="a rd-ta">RD</div>
    <div class="a brand-ta">இன்டர்லாக் பிரிக்ஸ்</div>
    <div class="a addr-ta">1/314, KPN பெட்ரோல் பங்க் அருகில்,<br>கொளத்தூர் - 636303,<br>மேட்டூர் (தாலுகா), சேலம் (மாவட்டம்)</div>
    <div class="a contact-ta"><div>தொலைபேசி : 8667038427</div><div>மின்னஞ்சல்&nbsp;&nbsp; : rdinterlockbricks@gmail.com</div></div>
    <div class="a title">விலைப்பட்டியல்</div>
    <div class="a rule"></div>
    <div class="a final">இறுதி விலை மதிப்பீடு பெறுபவர்</div>
    <div class="a fields">
      <div><span class="lbl">பெயர்</span><span class="colon">:</span> ${esc(d.customerName)}</div>
      <div><span class="lbl">முகவரி</span><span class="colon">:</span> ${esc(d.customerPlace)}</div>
      <div><span class="lbl">தொலைபேசி எண்</span><span class="colon">:</span> ${esc(d.customerPhone)}</div>
    </div>
    <div class="a date"><div><span class="dl">தேதி</span>: ${esc(d.dateLabel)}</div><div>&nbsp;மாநிலம் : தமிழ்நாடு</div></div>

    <table>
      <thead><tr><th>பொருள் பெயர்</th><th>அளவு</th><th>யூனிட் விலை</th><th>மொத்த தொகை</th></tr></thead>
      <tbody>${items}</tbody>
    </table>

    <div class="cols">
      <div class="left">
        <h3 class="terms-h">விதிமுறைகள் மற்றும் நிபந்தனைகள் :</h3>
        ${lis(TERMS_TA, "terms")}
        <h3 class="client-h">வாடிக்கையாளர் பொறுப்பு (Client Scope):</h3>
        ${lis(CLIENT_TA_BIG, "client big")}
        ${lis(CLIENT_TA, "client")}
      </div>
      <div class="right">
        <div class="total">மொத்த தொகை : ${num(d.total)}</div>
        <div class="payto">Pay To :</div>
        ${qr}
        <div class="gpay">Gpay&nbsp; / Phonepe&nbsp; : 7010414655</div>
        <h3 class="scope-h">எங்கள் பொறுப்பு (Our Scope):</h3>
        ${lis(["இன்டர்லாக் பிரிக்ஸ்", "போக்குவரத்து", "பிரிக்ஸ் ஏற்றுதல் கட்டணம்", "கட்டுமான (Laying) வேலை"], "scope")}
        <div class="scope-note">(இன்டர்லாக் பிரிக்ஸ் வேலை மட்டும்)</div>
        ${signature(d)}
      </div>
    </div>
  </section>`;
  }

  return `
  <section class="page en">
    ${logo}
    <div class="a brand-en">RD<br>Interlock bricks</div>
    <div class="a addr-en">1/314,near KPN petrol bunk ,<br>Kolathur-636303,Mettur(TK),Salem(DT).</div>
    <div class="a contact-en"><div><span class="cl">Phone No</span>: 8667038427</div><div><span class="cl">Email</span>: rdinterlockbricks@gmail.com</div></div>
    <div class="a title">Quotation</div>
    <div class="a rule"></div>
    <div class="a final">Final Quotation For</div>
    <div class="a fields">
      <div><span class="lbl">Name</span><span class="colon">:</span> ${esc(d.customerName)}</div>
      <div><span class="lbl">Address</span><span class="colon">:</span> ${esc(d.customerPlace)}</div>
      <div><span class="lbl">Phone No</span><span class="colon">:</span> ${esc(d.customerPhone)}</div>
    </div>
    <div class="a date"><div>Date : ${esc(d.dateLabel)}</div><div>State : Tamilnadu</div></div>

    <table>
      <thead><tr><th class="arimo">Item Name</th><th>Quantity</th><th class="arimo">Price / Unit</th><th class="lora">Amount</th></tr></thead>
      <tbody>${items}</tbody>
    </table>

    <div class="cols">
      <div class="left">
        <h3 class="terms-h">Terms and Conditions :</h3>
        ${lis(TERMS_EN, "terms", TERMS_EN_RED_BULLET)}
        <h3 class="client-h">Client Scope <span style="font-weight:400">:</span></h3>
        ${lis(CLIENT_EN, "client")}
      </div>
      <div class="right">
        <div class="total">Total Amount: ${num(d.total)}</div>
        <div class="payto">Pay To :</div>
        ${qr}
        <div class="gpay">Gpay&nbsp; / Phonepe&nbsp; : 7010414655</div>
        <h3 class="scope-h">Our Scope :</h3>
        ${lis(["( Interlock bricks&nbsp; + Transport + Loading Charges + Laying&nbsp; )", "Only&nbsp; Interlock Brick Work."], "scope")}
        ${signature(d)}
      </div>
    </div>
  </section>`;
}

export function buildQuotationHtml(d: QuotePdfData): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>${esc(d.number)}</title>
<style>
  @import url('https://fonts.googleapis.com/css2?family=Noto+Sans+Tamil:wght@400;700&family=Tinos:wght@400;700&family=Arimo:wght@700&family=Lora:wght@700&family=Archivo+Black&display=swap');
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; }
  /* Tinos/Arimo are metric clones of Times New Roman/Arial (the template's
     fonts); Tamil glyphs fall through to Noto Sans Tamil, as in the template. */
  body { font-family: 'Tinos', 'Noto Sans Tamil', serif; margin: 0; color: #000; }
  b { font-weight: 700; }
  .red { color: ${RED}; }
  /* min-height, NOT a fixed height with overflow:hidden: a clipped page
     silently drops line items from a money document. A very long quotation
     spills onto another sheet instead. Regression cover: run-pdf.ts TC-PDF-03. */
  .page { position: relative; width: 210mm; min-height: 297mm; padding: 208pt 44.5pt 4pt 41pt; page-break-after: always; }
  .page:last-child { page-break-after: auto; }
  .a { position: absolute; line-height: 1.15; white-space: nowrap; }

  .logo { position: absolute; left: 71.5pt; top: 25.2pt; width: 42.2pt; height: 43.9pt; }
  .ta .logo { left: 75pt; top: 28.2pt; }
  .brand-en { left: 121pt; top: 31pt; font-size: 12.5pt; font-weight: 700; line-height: 17pt; }
  .addr-en { left: 74pt; top: 73pt; width: 200pt; text-align: center; font-size: 8.6pt; line-height: 12pt; }
  .contact-en { left: 350pt; top: 53pt; font-size: 9.8pt; line-height: 13pt; }
  .contact-en .cl { display: inline-block; width: 49pt; }
  .rd-ta { left: 119pt; top: 20pt; font: 18.4pt 'Archivo Black', sans-serif; }
  .brand-ta { left: 119pt; top: 42pt; font-size: 14.5pt; font-weight: 700; }
  .addr-ta { left: 101pt; top: 69pt; width: 200pt; text-align: center; font-size: 7.6pt; font-weight: 700; line-height: 10pt; }
  .contact-ta { left: 345pt; top: 43pt; font-size: 9.8pt; font-weight: 700; line-height: 13pt; }

  .title { left: 0; right: 0; top: 97pt; text-align: center; font-size: 23.8pt; font-weight: 700; }
  .ta .title { top: 100.5pt; }
  .rule { left: 50.7pt; width: 515.3pt; top: 125.6pt; border-top: 1.5pt solid #000; }
  .ta .rule { left: 49pt; top: 129pt; }
  .final { left: 46pt; top: 128pt; font-size: 15pt; font-weight: 700; }
  .ta .final { left: 62pt; top: 131pt; font-size: 13.6pt; }
  .fields { left: 52pt; top: 155pt; font-size: 12pt; font-weight: 700; line-height: 16.6pt; }
  .fields .lbl { display: inline-block; width: 70pt; }
  .fields .colon { font-family: 'Lora', serif; font-size: 10.8pt; }
  .ta .fields { left: 61pt; top: 157pt; font-size: 10.4pt; line-height: 14.6pt; }
  .ta .fields .lbl { width: 115pt; }
  .date { left: 392pt; top: 137pt; font-size: 11.7pt; font-weight: 700; line-height: 16pt; }
  .ta .date { left: 391pt; top: 135pt; }
  .ta .date .dl { display: inline-block; width: 58pt; }

  table { width: 509.7pt; border-collapse: collapse; table-layout: fixed; }
  th, td { border: 1.8pt solid #000; text-align: center; vertical-align: middle; }
  th { background: ${HEADER_BLUE}; height: 62.7pt; font-size: 13.2pt; font-weight: 700; }
  .ta th { height: 42.3pt; font-size: 11.2pt; }
  th:nth-child(1) { width: 127.5pt; } th:nth-child(2) { width: 121.5pt; } th:nth-child(3) { width: 114.6pt; }
  .arimo, td { font-family: 'Arimo', 'Noto Sans Tamil', sans-serif; }
  .lora { font-family: 'Lora', serif; }
  td { font-size: 11.2pt; font-weight: 700; line-height: 15pt; padding: 3pt 6pt; }
  .ta td.item { text-align: left; padding-left: 12pt; line-height: 14pt; }

  .cols { display: flex; margin-left: -10pt; }
  .left { width: 331.4pt; flex: none; }
  .ta .left { width: 329.7pt; }
  .right { flex: 1; }
  h3 { margin: 0; font-weight: 700; }
  ul { list-style: none; margin: 0; padding: 0 0 0 21pt; }
  li { position: relative; }
  li::before { content: "\\2022"; position: absolute; left: -13pt; color: #000; font-family: 'Tinos', serif; }
  li.rb, li.rb::before { color: ${RED}; }

  .terms-h { margin: 17pt 0 4pt 3pt; font-size: 13.1pt; }
  .terms { font-size: 10.7pt; line-height: 14.2pt; width: 291pt; }
  .client-h { margin: 15pt 0 3pt 3pt; font-size: 12.9pt; }
  .client { font-size: 9.9pt; line-height: 13.5pt; padding-left: 19pt; width: 219pt; }
  .ta .terms-h { margin: 20pt 0 1pt 2pt; font-size: 11.9pt; }
  .ta .terms { font-size: 8.3pt; line-height: 11pt; padding-left: 16pt; width: 343pt; }
  .ta .client-h { margin: 18pt 0 11pt 0; font-size: 9.4pt; }
  .ta .client { font-size: 7.7pt; line-height: 10.3pt; padding-left: 13pt; width: 260pt; }
  .ta .client.big { font-size: 8.6pt; line-height: 12pt; padding-left: 15pt; }

  .total { margin-top: 4pt; height: 27pt; line-height: 27pt; background: ${TOTAL_BLUE}; padding-left: 26.6pt; font-size: 10.5pt; font-weight: 700; }
  .ta .total { margin-top: 23pt; font-size: 9.5pt; }
  .payto { margin: 28pt 0 0 25pt; font: 700 11.4pt 'Lora', serif; }
  .qr { display: block; width: 97pt; height: 97pt; margin: 12pt 0 0 64pt; }
  .gpay { margin: 6pt 0 0 35.5pt; font-size: 11.1pt; font-weight: 700; }
  .scope-h { margin: 50pt 0 0 25pt; font-size: 13.8pt; }
  .scope { font-size: 9.8pt; line-height: 13.5pt; margin-top: 18pt; padding-left: 42pt; }
  .scope li::before { left: -10pt; }
  .ta .scope-h { margin: 30pt 0 0 19pt; font-size: 9.8pt; }
  .ta .scope { margin-top: 14pt; padding-left: 38pt; }
  .scope-note { margin-left: 19pt; white-space: nowrap; font-size: 9.8pt; line-height: 13.5pt; }
  .sign { margin: 44pt 0 0 61pt; width: 124pt; text-align: center; font: 700 9pt 'Arimo', sans-serif; color: #1d3fbf; }
  .sign img { display: block; width: 100%; }
  .sign img:not(.stamp) { height: 34pt; object-fit: contain; }
</style>
</head>
<body>
  ${page(d, "ta")}
  ${page(d, "en")}
</body>
</html>`;
}
