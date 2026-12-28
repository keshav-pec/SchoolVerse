import type { ReactNode } from 'react';

/** Every GST explanation in one place, so the same idea reads the same on every screen. */

export const OVERVIEW_INTRO: ReactNode = (
  <p>
    Answer three questions once. After that, SchoolVerse works out the GST on every bill by itself. Not sure about an answer? Pick <b>Not Sure</b> and ask your accountant.
  </p>
);

export const SETTINGS_INTRO: ReactNode = (
  <p>
    The school’s GST numbers, the tax codes, and which code each fee type uses. The rates that came with SchoolVerse are <b>examples</b>. Please confirm them with your accountant.
  </p>
);

export const RECORDS_INTRO: ReactNode = (
  <p>
    The GST working for one month. Fix the <b>Needs review</b> items first. The downloads are a <b>working copy, not a filed return</b>. Your accountant files the return.
  </p>
);

export const TIP_GSTIN: ReactNode = (
  <p>
    A <b>GSTIN</b> is the school’s 15-character GST number, like 03AAAAA0000A1ZC. The first two digits are the state. It is on the GST certificate. A school that sells only exempt education often does not have one.
  </p>
);

export const TIP_HSN: ReactNode = (
  <p>
    A code that says what is sold. Goods have an <b>HSN</b> code (school uniform: 6203). Services have an <b>SAC</b> code that starts with 99 (education: 9992). It is printed on the bill. Your accountant knows the right one.
  </p>
);

export const TIP_TAX_CODE: ReactNode = (
  <p>Most school tuition is usually exempt from GST, but not everything is. Uniforms, for example, may be taxable. Ask your accountant which code each fee needs.</p>
);

export const TIP_TAX_KINDS: ReactNode = (
  <>
    <p>The tax is ₹0 in three of these, but the government counts them apart:</p>
    <ul>
      <li>
        <b>Taxable:</b> GST is added, such as 5% on uniforms.
      </li>
      <li>
        <b>Exempt:</b> the law says no GST, such as school tuition.
      </li>
      <li>
        <b>Nil rated:</b> GST applies, but the rate is 0%.
      </li>
      <li>
        <b>Out of scope:</b> GST has nothing to do with it, such as a fine.
      </li>
    </ul>
  </>
);

export const TIP_ITC: ReactNode = (
  <>
    <p>
      <b>ITC</b> (input tax credit) is GST the school paid on a purchase that it may take back. Schools often have mostly exempt fees. Your accountant decides what to claim.
    </p>
    <ul>
      <li>
        <b>Claim:</b> the tax is kept to set off against GST the school owes.
      </li>
      <li>
        <b>Don’t claim:</b> the tax is added to the cost.
      </li>
      <li>
        <b>Decide later:</b> the expense waits until someone decides.
      </li>
    </ul>
  </>
);

export const TIP_CAMPUSES: ReactNode = <p>A campus has one GST number at a time. A campus in another state needs that state’s own number.</p>;

export const TIP_FEE_TYPES: ReactNode = (
  <p>
    Each fee type needs a tax code before it can be billed. Tick the ones that are alike and set their code together. A change is used on new bills only. Bills already issued stay as they are.
  </p>
);

export const TAX_CATEGORY_LABELS: Record<string, string> = {
  EXEMPT: 'Exempt',
  NIL_RATED: 'Nil rated',
  OUT_OF_SCOPE: 'Out of scope',
  TAXABLE: 'Taxable',
};
