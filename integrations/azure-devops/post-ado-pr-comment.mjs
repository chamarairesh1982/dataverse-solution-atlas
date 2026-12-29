#!/usr/bin/env node
/**
 * Zero-dependency Azure DevOps Pull Request Commenter for Dataverse Solution Atlas.
 * Posts or updates an idempotent ALM, Health Score, Blast Radius & Security Role Privilege Drift
 * comment thread directly on Azure Repos PRs using SYSTEM_ACCESSTOKEN (REST API v7.1).
 *
 * Usage:
 *   node integrations/azure-devops/post-ado-pr-comment.mjs --base v1-atlas.json --target v2-atlas.json [--dry-run]
 */
import { loadAtlasFile } from '../../src/engine.mjs';
import { diffAtlases } from '../../src/parser/diff-atlas.mjs';
import { formatPrCommentMarkdown } from '../../scripts/pr-comment.mjs';

const THREAD_MARKER = '<!-- dataverse-solution-atlas-pr-report -->';

export function buildAdoPrPayload(baseAtlas, targetAtlas) {
  const diff = diffAtlases(baseAtlas, targetAtlas);
  const body = `${THREAD_MARKER}\n${formatPrCommentMarkdown(diff)}`;
  return {
    diff,
    body,
    threadPayload: {
      comments: [
        {
          parentCommentId: 0,
          content: body,
          commentType: 1,
        },
      ],
      status: diff.counts.newRisks > 0 || diff.counts.privilegeEscalations > 0 ? 1 : 4, // 1=Active, 4=Closed/Info
    },
  };
}

export async function postAdoPrComment({ baseAtlas, targetAtlas, env = process.env, fetchImpl = fetch, dryRun = false }) {
  const { diff, body, threadPayload } = buildAdoPrPayload(baseAtlas, targetAtlas);
  if (dryRun) {
    return { dryRun: true, status: 'dry-run', diff, body, threadPayload };
  }

  const orgUrl = (env.SYSTEM_COLLECTIONURI || '').replace(/\/+$/, '');
  const project = env.SYSTEM_TEAMPROJECT || '';
  const repoId = env.BUILD_REPOSITORY_ID || '';
  const prId = env.SYSTEM_PULLREQUEST_PULLREQUESTID || '';
  const token = env.SYSTEM_ACCESSTOKEN || env.AZURE_DEVOPS_PAT || '';

  if (!orgUrl || !project || !repoId || !prId || !token) {
    throw new Error(
      'Missing Azure DevOps PR environment variables (SYSTEM_COLLECTIONURI, SYSTEM_TEAMPROJECT, BUILD_REPOSITORY_ID, SYSTEM_PULLREQUEST_PULLREQUESTID, SYSTEM_ACCESSTOKEN).'
    );
  }

  const baseUrl = `${orgUrl}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repoId)}/pullRequests/${encodeURIComponent(prId)}/threads?api-version=7.1`;
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  // Find existing Dataverse Solution Atlas thread to update idempotently
  const listRes = await fetchImpl(baseUrl, { method: 'GET', headers });
  if (!listRes.ok) {
    throw new Error(`Azure DevOps GET threads failed (${listRes.status})`);
  }
  const existing = await listRes.json();
  const match = (existing.value || []).find((t) =>
    (t.comments || []).some((c) => typeof c.content === 'string' && c.content.includes(THREAD_MARKER))
  );

  if (match && match.comments?.[0]?.id) {
    const patchUrl = `${orgUrl}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repoId)}/pullRequests/${encodeURIComponent(prId)}/threads/${match.id}/comments/${match.comments[0].id}?api-version=7.1`;
    const patchRes = await fetchImpl(patchUrl, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ content: body }),
    });
    if (!patchRes.ok) throw new Error(`Azure DevOps PATCH comment failed (${patchRes.status})`);
    return { updated: true, threadId: match.id, diff };
  }

  const postRes = await fetchImpl(baseUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(threadPayload),
  });
  if (!postRes.ok) throw new Error(`Azure DevOps POST thread failed (${postRes.status})`);
  const created = await postRes.json();
  return { created: true, threadId: created.id, diff };
}

if (
  import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` ||
  process.argv[1]?.endsWith('post-ado-pr-comment.mjs')
) {
  const args = process.argv.slice(2);
  const baseIdx = args.indexOf('--base');
  const targetIdx = args.indexOf('--target');
  const dryRun = args.includes('--dry-run');
  if (baseIdx < 0 || targetIdx < 0) {
    console.error('Usage: node integrations/azure-devops/post-ado-pr-comment.mjs --base <v1.json> --target <v2.json> [--dry-run]');
    process.exit(1);
  }
  const baseAtlas = loadAtlasFile(args[baseIdx + 1]);
  const targetAtlas = loadAtlasFile(args[targetIdx + 1]);
  postAdoPrComment({ baseAtlas, targetAtlas, dryRun })
    .then((res) => {
      if (dryRun) console.log(res.body);
      else console.log(`Azure DevOps PR comment synced (thread ${res.threadId}).`);
    })
    .catch((err) => {
      console.error('ADO PR Comment Error:', err.message);
      process.exit(1);
    });
}
