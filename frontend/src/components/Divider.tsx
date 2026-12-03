// The short hairline that opens the page and parts one section from the next.
// Sections are told apart by this and by white space, never by a box.
export function Divider() {
  return <div aria-hidden="true" className="mx-auto h-[1.5px] w-[72px] bg-border" />;
}
