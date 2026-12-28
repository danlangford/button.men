# hosting Specification

## Purpose
Where button.men runs, what it costs, and what keeping it running asks of the devs.

## Requirements

### Requirement: Runs for free
The site, including pull request preview deployments, SHALL run at no ongoing cost at expected traffic, and SHALL NOT start charging without a dev's approval.

#### Scenario: Normal month
- **WHEN** a month passes at normal traffic
- **THEN** the hosting bill is $0

#### Scenario: Free limits reached
- **WHEN** traffic exceeds what is free
- **THEN** the site degrades or stops rather than incurring charges, and the devs are told

### Requirement: Served at button.men over HTTPS
The site SHALL be served at `https://button.men`.

#### Scenario: Plain HTTP
- **WHEN** a player visits `http://button.men`
- **THEN** they are redirected to `https://button.men`

### Requirement: Nothing to babysit
The site SHALL NOT need a server that a dev patches or restarts by hand.

#### Scenario: Deploying
- **WHEN** a change is merged to `main`
- **THEN** it deploys automatically

### Requirement: Pull request previews have a temporary address and lifecycle
Each pull request preview SHALL be available at a distinct, stable hostname that identifies its pull request, such as `pr21.button.men`. It SHALL be available while its pull request is active, but SHALL be torn down after 14 days without new commits or an explicitly triggered deployment, when the pull request is closed or merged, or when an authorized maintainer explicitly triggers teardown. A subsequent push to an open pull request SHALL deploy its preview again.

#### Scenario: Pull request is opened or updated
- **WHEN** a pull request is opened or updated
- **THEN** its preview is deployed or updated at its distinct pull-request hostname and is available for review

#### Scenario: Pull request is closed or merged
- **WHEN** a pull request is closed or merged
- **THEN** its preview deployment and hostname are removed

#### Scenario: Preview has no new commits for 14 days
- **WHEN** 14 days pass without a new commit or explicitly triggered deployment of an open pull request
- **THEN** its preview deployment and hostname are removed

#### Scenario: A commit is pushed after inactivity cleanup
- **WHEN** a new commit is pushed to an open pull request whose preview was removed for inactivity
- **THEN** its preview is deployed again at the same pull-request hostname

#### Scenario: Preview teardown is explicitly triggered
- **WHEN** an authorized maintainer triggers teardown for a preview
- **THEN** that preview deployment and hostname are removed

### Requirement: Authorized manual preview deployment
An authorized maintainer SHALL be able to explicitly deploy the current head of an open same-repository pull request targeting main at the same preview hostname, refreshing the 14-day inactivity period.

#### Scenario: Preview deployment is explicitly triggered
- **WHEN** an authorized maintainer requests deployment of an open same-repository pull request targeting main
- **THEN** the latest pull request commit is deployed at its stable preview hostname and the inactivity period starts again

#### Scenario: Manual deployment is not eligible
- **WHEN** the requested pull request is closed, from a fork, or targets a branch other than main
- **THEN** the manual deployment is rejected without changing a preview
