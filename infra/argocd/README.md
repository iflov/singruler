# ArgoCD GitOps Follow-up

> Not in use since 2026-12-29: the project runs locally with Docker Compose
> ([ADR-001](../../docs/adr/ADR-001-deployment-orchestration.md)). Kept for a
> possible redeployment.

This directory holds the optional Week4 GitOps handoff manifests. Apply them
only after the base `infra/k8s` resources exist and the current live resources
match Git.

1. Install ArgoCD in the `argocd` namespace.
2. Register this repository with read access.
3. Start with automated sync disabled if live resources were previously
   applied by `kubectl`; compare diffs before enabling prune.
4. Move Secret management to SealedSecrets, External Secrets, or a manual
   out-of-band Secret process before putting production values in Git.
5. Keep GitHub Actions responsible for image build and immutable tag updates;
   let ArgoCD pull and apply the manifests.
