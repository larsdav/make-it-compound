import { defineConfig } from "sanity";
import { structureTool } from "sanity/structure";
import { visionTool } from "@sanity/vision";
import { table } from "@sanity/table";
import { blockContentType } from "./sanity/schemaTypes/blockContentType";
import { categoryType } from "./sanity/schemaTypes/categoryType";
import { postType } from "./sanity/schemaTypes/postType";
import { authorType } from "./sanity/schemaTypes/authorType";

export default defineConfig({
  name: "make-it-compound",
  title: "Make It Compound",
  projectId: "gyw86hod",
  dataset: "production",
  plugins: [structureTool(), visionTool(), table()],
  schema: {
    types: [blockContentType, categoryType, postType, authorType],
  },
});
