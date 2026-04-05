#!/usr/bin/env node

// Granola MCP Server
// Wraps the Granola Enterprise API (https://public-api.granola.ai/v1)
// as an MCP server over stdio transport.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const API_BASE = "https://public-api.granola.ai/v1";
const API_KEY = process.env.GRANOLA_API_KEY;

if (!API_KEY) {
  console.error("GRANOLA_API_KEY environment variable is required");
  process.exit(1);
}

async function granola(path, params = {}) {
  const url = new URL(`${API_BASE}${path}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${API_KEY}` },
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Granola API ${res.status}: ${body}`);
  }
  return res.json();
}

const server = new McpServer({
  name: "granola",
  version: "1.0.0",
});

// List meeting notes
server.tool(
  "list_notes",
  "List recent meeting notes from Granola. Returns titles, owners, dates. Supports date filtering and pagination.",
  {
    page_size: z.number().min(1).max(30).default(10).describe("Number of notes per page (1-30)"),
    created_after: z.string().optional().describe("Return notes created after this date (YYYY-MM-DD)"),
    created_before: z.string().optional().describe("Return notes created before this date (YYYY-MM-DD)"),
    updated_after: z.string().optional().describe("Return notes updated after this date (YYYY-MM-DD)"),
    cursor: z.string().optional().describe("Pagination cursor from previous response"),
  },
  async ({ page_size, created_after, created_before, updated_after, cursor }) => {
    const data = await granola("/notes", {
      page_size,
      created_after,
      created_before,
      updated_after,
      cursor,
    });
    return {
      content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    };
  }
);

// Get a specific note with full details
server.tool(
  "get_note",
  "Get a specific Granola meeting note by ID. Returns title, summary, attendees, calendar event, and optionally the transcript.",
  {
    note_id: z.string().regex(/^not_[a-zA-Z0-9]{14}$/).describe("The note ID (format: not_XXXXXXXXXXXXXX)"),
    include_transcript: z.boolean().default(false).describe("Include the full meeting transcript"),
  },
  async ({ note_id, include_transcript }) => {
    const params = include_transcript ? { include: "transcript" } : {};
    const data = await granola(`/notes/${note_id}`, params);
    return {
      content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    };
  }
);

// Start
const transport = new StdioServerTransport();
await server.connect(transport);
