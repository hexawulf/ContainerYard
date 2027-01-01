# This file is never built. It lists the images that the release workflow,
# scripts/test-visual.sh and the guide use, so that Dependabot opens a pull request when a new
# one is out. Copy the new digest to the place named above each line; a unit test
# fails while the two differ.

# Dockerfile, first line
FROM docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183

# release.yml and ci.yml, "Set up Buildx"
FROM moby/buildkit:buildx-stable-1@sha256:806a47f64ca083ba5729962932a9a5221cce2caf09948e20e671161835091f0c

# release.yml, "Build the image", sbom
FROM docker/buildkit-syft-scanner:stable-1@sha256:a190379321cf51fba8c284a1834555b55e7bf58d577d574db23370461defc430

# release.yml, "Set up QEMU"
FROM tonistiigi/binfmt:latest@sha256:400a4873b838d1b89194d982c45e5fb3cda4593fbfd7e08a02e76b03b21166f0

# release.yml, TRIVY_IMAGE
FROM aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36

# DEPLOYMENT.md, "Remote Hosts"
FROM ghcr.io/google/cadvisor:v0.62.0@sha256:9147ad910480c9e00cc47cd5519b9477de2e91c643faa9f85f1226cb3a23d8f3
FROM amir20/dozzle:v11.6.7@sha256:2bfe2e4a8616969a5a6e640a9c56919b11ac10257537d05ce4d250fede45a4b9

# scripts/test-visual.sh, IMAGE (goes with the @playwright/test version)
FROM mcr.microsoft.com/playwright:v1.66.1@sha256:07fc423d482c7c7f6d901f2f0ed3b1c8d091210f10d413a4ea03d8d3a24ec8d7
