# Milestone 4 testing

Run these commands from the repository root.

| Command | Checks |
| --- | --- |
| `scripts/run_tests.sh` or `scripts/run_tests.sh --unit` | Five Python test suites with coverage, then JavaScript lint and unit tests |
| `scripts/run_tests.sh --all` | Unit checks, followed by the full system suite |
| `scripts/run_system_tests.sh --all` | Seeded-report HTTP smoke check, JavaScript lint, 29 Express unit and integration tests with coverage, and seven Playwright Chromium tests. This is the default for the system script. |
| `scripts/run_system_tests.sh --integration` | Seeded-report HTTP smoke check, JavaScript lint, and 29 Express unit and integration tests with coverage |
| `scripts/run_system_tests.sh --smoke` | Start the test stack and verify that `GET /api/report/AAPL` returns the seeded data version over HTTP |

## Requirements

- Python 3.12 or newer and `uv` for the Python suites. CI explicitly selects Python 3.12.
- Node.js 22.13 or newer within 22.x, or Node.js 24 or newer, with `npm`. CI uses Node 22. If your current shell uses Node 23, select a supported version for that shell using your Node version manager.
- A running Docker engine with Docker Compose supporting `docker compose up --wait` for the system script and `scripts/run_tests.sh --all`.
- Access to package registries for the initial dependency installs, container registries for test images, and the Playwright Chromium download for browser tests. The tests use fixtures and require no SEC contact, cloud credentials, or W&B secrets.

## Running one service

Run this from any of the five Python service directories under `src/`: `data-collector`, `data-processor`, `trade-matcher`, `ml-pipeline`, or `model-deploy`.

```bash
uv sync --frozen --all-extras
uv run --frozen pytest -q --cov=. --cov-fail-under=50 \
  --cov-report=term-missing --cov-report=xml --cov-report=html --junitxml=test-results.xml
```

For frontend lint and JavaScript unit tests, run this from the repository root.

```bash
cd src/frontend-app
npm ci
npm run lint
npm run test:unit
```

Use the system script for integration and browser tests. It starts the fixture stack and sets the local database and service URLs those suites require.

## System test stack

The [test Compose file](../docker-compose.ci.yml) starts the real containerized Express app and a PostgreSQL database with pgvector and synthetic seed data. A Node service supplies deterministic HTTP responses for embeddings, LLM answers, and matched trades, including errors used by the tests. The integration suite exercises Express handlers with the fixture database and downstream service. Playwright navigates the running app in Chromium and lets browser requests reach its real `/api` routes.

Each run creates its own Compose project, binds services to temporary loopback ports, and stores the fixture database in memory. On exit, the script collects logs and removes resources belonging to that project.

## Coverage and test counts

Each Python suite and the Express backend have a 50% line coverage threshold. Reports measure service source code and exclude tests and fixtures. The JavaScript coverage report measures backend JavaScript at the frontend service root and under `lib/` using c8; browser scripts and test/configuration files are excluded. Browser checks exercise the UI and HTTP flows.

| Suite | Tests | Line coverage from a local full run |
| --- | ---: | ---: |
| Data collector | 15 | 98.52% |
| Data processor | 15 | 63.56% |
| Trade matcher | 77 | 84.44% |
| ML pipeline | 5 | 56.25% |
| Embedding API (`model-deploy`) | 9 | 100.00% |
| Express | 20 unit + 9 integration | 97.40% |
| Playwright Chromium | 7 | — |

The full suite covers 157 distinct tests. The system script reruns the 20 Express unit tests with the nine integration tests to produce the combined coverage report. The HTTP smoke check runs separately.

Coverage and fixture results describe software behavior. Model quality requires evaluation with real weights and representative data, such as the trade-matcher evaluation documented in the [Milestone 3 write-up](ms3/README.md). The Milestone 4 rehearsal with real model artifacts was explicitly deferred. It requires local trained artifacts or refreshed Google Cloud authentication to retrieve the private weights. Fixture-backed CI is not evidence that this real-model rehearsal passed.

## CI and reports

[GitHub Actions CI](../.github/workflows/ci.yml) runs on pushes to `milestone4` and `test/**`, on pull requests targeting `main` or `milestone4`, and on manual dispatch. The workflow uses read-only repository access and exposes the **MS4 CI complete** gate, which requires pre-commit, all Python jobs, JavaScript unit checks, image builds, the frontend image smoke check, and the system/browser job to succeed. The [deployment workflow](../.github/workflows/deploy.yml) calls CI before deployment from `main`. Pushes to test branches run checks only.

CI keeps these artifacts for seven days. The same report paths are available after running the corresponding checks locally.

| Artifact | Paths and contents |
| --- | --- |
| `coverage-<service>` | Each Python service's `coverage.xml`, `htmlcov/`, and JUnit `test-results.xml` |
| `ms4-system-tests` | `src/frontend-app/coverage/`, Express JUnit `src/frontend-app/test-results.xml`, Playwright HTML `src/frontend-app/playwright-report/`, Playwright JUnit and failure traces under `src/frontend-app/test-results/`, and container and cleanup logs under `.test-artifacts/` |

## Troubleshooting

- **Docker is unavailable.** Start Docker Desktop or your Docker engine. Confirm that `docker info` and `docker compose version` succeed. For startup or cleanup failures, check the printed artifact directory for `containers.log` and `cleanup.log`.
- **Chromium is unavailable.** The full system script installs Chromium. If Linux reports missing browser libraries, run `npm ci` and `npx playwright install --with-deps chromium` from `src/frontend-app`, then rerun the system script.

## Merge requirements and permissions

The workflow publishes a stable **MS4 CI complete** result. A repository admin must make this check required on `milestone4` to block merges when checks fail; adding the workflow does not change branch protection automatically. The CI code uses `contents: read`, and regular tests do not need cloud or production secrets. Pushing workflow-file changes requires a Git credential permitted to update workflows.

## Failure-gate verification

Local negative controls confirmed that an undefined JavaScript variable fails ESLint, an intentionally failing Node test exits nonzero, and setting the JS or Python coverage threshold to 100% rejects the measured coverage. The browser suite also caught the stale Congress empty-state message before the application fix. These checks verify failure propagation, not just the successful path. Generated reports and controls remain outside committed application data.
