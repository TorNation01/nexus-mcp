# github

GitHub REST client via [Octokit](https://github.com/octokit/octokit.js).

## Tools

- `github.whoami`
- `github.list_repos` `(owner?)`
- `github.repo_info` `(owner?, repo)`
- `github.list_issues` `(owner?, repo, state?)`
- `github.create_issue` `(owner?, repo, title, body?, labels?)`
- `github.list_prs` `(owner?, repo, state?)`
- `github.get_file` `(owner?, repo, path, ref?)` — returns UTF-8 text.
- `github.list_actions` `(owner?, repo)`

`owner` falls back to `defaultOwner` from config when omitted.

## Config

```yaml
token: ${GITHUB_TOKEN}
defaultOwner: nathangould
userAgent: nexus-mcp
```

## Token scopes

The minimal classic-PAT scopes for the read tools are `repo:status`, `public_repo` and `read:org`. To use `create_issue` you need `repo` (private) or `public_repo`. For private repos and Actions, full `repo` + `actions:read` is required.
