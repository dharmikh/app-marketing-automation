export interface RepoInfo {
  fullName: string;
  url: string;
  branch: string;
  isPrivate: boolean;
  commit: string;
}

/** Accepts https://github.com/owner/repo, with or without .git or a trailing slash. */
export function parseRepoUrl(input: string): string {
  const match = /^https:\/\/github\.com\/([a-z\d](?:[a-z\d-]{0,38}))\/([\w.-]{1,100}?)(?:\.git)?\/?$/i.exec(input.trim());
  if (!match || match[2] === '.' || match[2] === '..') {
    throw new Error('Use a repository address like https://github.com/owner/repo');
  }
  return `${match[1]}/${match[2]}`;
}

async function getJson(path: string, token: string | undefined, fetcher: typeof fetch): Promise<any> {
  const response = await fetcher(`https://api.github.com${path}`, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'app-marketing-automation',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(30_000),
  });

  // Classic tokens list their scopes. "repo" allows writing, which this project must never be able to do.
  const scopes = (response.headers.get('x-oauth-scopes') ?? '').split(',').map((s) => s.trim());
  if (scopes.includes('repo') || scopes.includes('public_repo')) {
    throw new Error('APP_REPO_TOKEN can write to your repositories. Use a fine-grained token with read-only Contents access');
  }
  if (response.ok) return response.json();

  if (response.status === 401) throw new Error('GitHub rejected APP_REPO_TOKEN. It may be wrong or expired');
  if (response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0') {
    throw new Error('GitHub request limit reached. Try again within an hour');
  }
  if (response.status === 404 || response.status === 403) {
    throw new Error(token
      ? 'Repository not found, or APP_REPO_TOKEN has no access to it'
      : 'Repository not found. If it is private, add a read-only APP_REPO_TOKEN to .env');
  }
  if (response.status === 409) throw new Error('The repository is empty');
  throw new Error(`GitHub returned an error (HTTP ${response.status})`);
}

export async function getRepoInfo(fullName: string, token?: string, fetcher: typeof fetch = fetch): Promise<RepoInfo> {
  const repo = await getJson(`/repos/${fullName}`, token, fetcher);
  const query = new URLSearchParams({ sha: repo.default_branch, per_page: '1' });
  const commits = await getJson(`/repos/${repo.full_name}/commits?${query}`, token, fetcher);
  if (!commits[0]?.sha) throw new Error('The repository is empty');
  return {
    fullName: repo.full_name,
    url: `https://github.com/${repo.full_name}`,
    branch: repo.default_branch,
    isPrivate: repo.private,
    commit: commits[0].sha,
  };
}
