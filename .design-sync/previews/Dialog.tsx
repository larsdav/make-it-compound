import { Dialog, Button } from "make-it-compound";

const noop = () => {};

// Rendered open so the modal is visible in the card (cfg.overrides.Dialog =
// cardMode "single"). The dialog portals to the document body and fills it.
export function Default() {
  return (
    <Dialog
      open
      onClose={noop}
      title="Delete this category?"
      footer={
        <>
          <Button variant="neutral" size="sm">Cancel</Button>
          <Button variant="destructive" size="sm">Delete</Button>
        </>
      }
    >
      Transactions in “Coffee” will move to Uncategorized. This can’t be undone.
    </Dialog>
  );
}
