# Check numbers and original printing

NJ, PA, company payroll, and manual checks share one server-side number sequence
and an append-only number registry. Every reservation consumes its number
permanently. Canceling, closing an unused draft, or voiding an issued check never
makes that number available again. Gaps are expected.

## Printing

Previews are drafts or non-negotiable copies. A current staged reservation must
obtain a first-wins server permission before one original print attempt. The
server freezes the details and grants an entire batch atomically; overlapping
windows, repeated clicks, and lost claim replies cannot obtain another grant.
An uncertain claim response must be recovered from the unfinished-check list;
it must not be retried as an original.

The client activates an opaque, number-bound permission synchronously around
the native print call, then restores copy rendering in `afterprint` and
`finally`. Loading fonts and preparing layout happens while only copies are
rendered. Keyboard printing, saved checks, and the archive use copies with
`COPY - NOT NEGOTIABLE`, no signature line, and no live MICR bank information.
Manual checks produce one original at the top and two non-negotiable copies.

After printing, choose **Printed — save** only if the original actually printed.
This posts the frozen check and its employee payments exactly once. Unfinished
checks remain available in **Printed checks** for confirmation later. Canceling
an unsuccessful print retains the unused number; start a new check with a new
number. Existing printing reservations at the cutover are treated as already
consumed, remain confirmable, and cannot obtain another original.

The database rejects direct ledger inserts, number changes, history deletion,
legacy issuance RPCs, and another payroll check for an already paid employee
and period, including company-check components. It retains existing financial
records and historical duplicates without rewriting or voiding them. Cash
payments remain available for periods without a saved payment or check claim.

## Physical limits

Reload all active NJ, PA, and MSI browser tabs after this release. Already open
old code and downloaded PDFs cannot be revoked. The application cannot control
the operating system's Copies field, a copied PDF, a photocopier, or bank OCR.
Select one copy for an original. Replacement of an original that may have
reached the bank requires bank status/stop-payment review and an explicitly
authorized replacement; an archive copy is never a replacement original.

The bundled E-13B font uses 12 pt, weight 400, and zero tracking, producing a
3.175 mm (0.125 inch) cell. Serial, routing, and account fields have independent
right-edge anchors so serial length cannot move routing/account data. Existing
bank digits, delimiters, and account format are preserved. Specifications:
[CPB business-check guide](https://www.cpb.bank/media/bbjm4dqf/check-printing-specifications-business.pdf)
and [Xerox MICR fundamentals](https://download.support.xerox.com/pub/docs/DocuPrint_100_100MX/userdocs/any-os/en/MICRFundFinal_701P22140.pdf).
Browser/PDF geometry does not certify a physical printer, magnetic toner, stock,
or TD Bank reader acceptance. Use actual-size printing and bank-approved stock
and printer calibration.
