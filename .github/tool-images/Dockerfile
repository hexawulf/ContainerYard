# This file is never built. It lists the images that the release workflow and
# scripts/test-visual.sh use, so that Dependabot opens a pull request when a new
# one is out. Copy the new digest to the place named above each line; a unit test
# fails while the two differ.

# Dockerfile, first line
FROM docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183

# release.yml, "Set up Buildx"
FROM moby/buildkit:buildx-stable-1@sha256:806a47f64ca083ba5729962932a9a5221cce2caf09948e20e671161835091f0c

# release.yml, "Set up QEMU"
FROM tonistiigi/binfmt:latest@sha256:400a4873b838d1b89194d982c45e5fb3cda4593fbfd7e08a02e76b03b21166f0

# release.yml, TRIVY_IMAGE
FROM aquasec/trivy:0.76.1@sha256:790fd66d1697395d8693d1acaa1ea702406a20f109b6fc7bac8db623eca6c06c

# scripts/test-visual.sh, IMAGE (goes with the @playwright/test version)
FROM mcr.microsoft.com/playwright:v1.66.1@sha256:07fc423d482c7c7f6d901f2f0ed3b1c8d091210f10d413a4ea03d8d3a24ec8d7
