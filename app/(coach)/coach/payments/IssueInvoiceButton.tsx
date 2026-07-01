"use client";

import { useState } from "react";
import Button from "@/components/ui/Button";
import Dialog from "@/components/ui/Dialog";
import IssueInvoiceForm, { type ClientOption } from "./IssueInvoiceForm";
import type { CoachServiceResponse } from "@/schemas/api/responses";

/** Header CTA on the payments page: opens the "bill a client" dialog. */
export default function IssueInvoiceButton({
  clients,
  services,
}: {
  clients: ClientOption[];
  services: CoachServiceResponse[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)} disabled={clients.length === 0}>
        Bill a client
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Bill a client">
        <IssueInvoiceForm clients={clients} services={services} onDone={() => setOpen(false)} />
      </Dialog>
    </>
  );
}
