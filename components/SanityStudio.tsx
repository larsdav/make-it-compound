"use client";

import { NextStudio } from "next-sanity/studio";
import config from "@/sanity.config";

export default function SanityStudio() {
  const props = { config } as React.ComponentProps<typeof NextStudio>;
  return <NextStudio {...props} />;
}
