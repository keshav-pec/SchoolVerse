import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * Prints `children` and nothing else. The copy sits outside the page (and any open dialog), so a long page is never cut off.
 * Call `print()` to open the browser's print window.
 */
export function usePrintArea(children: () => ReactNode) {
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    if (!printing) return;
    window.print();
    setPrinting(false);
  }, [printing]);
  return { print: () => setPrinting(true), area: printing ? createPortal(<div className="sv-print hidden print:block">{children()}</div>, document.body) : null };
}
