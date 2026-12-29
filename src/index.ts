#!/usr/bin/env node

/**
 * MCP Server for FactorialHR - Hierarchical Tool Discovery
 *
 * v8.0.0 introduces hierarchical tool discovery to reduce context usage.
 * Instead of one tool per operation, there is one tool per category.
 *
 * This file re-exports from the modular src/tools/ directory.
 * All tools, resources, and prompts are now organized by domain.
 */

export * from './tools/index.js';
