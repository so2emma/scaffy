name: Deploy

on:
  push:
    branches:
      - main
  workflow_dispatch:

env:
  REGISTRY: ghcr.io
  IMAGE_NAME: ${'$'}{{ github.repository }}

jobs:
  build-and-deploy:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write
    
    steps:
      - name: Checkout code
        uses: actions/checkout@v4
      
      - name: Set up Java
        uses: actions/setup-java@v4
        with:
          java-version: '17'
          distribution: 'temurin'
          cache: 'maven'
      
      - name: Build and test
        run: mvn clean verify
      
      - name: Log in to Container Registry
        uses: docker/login-action@v3
        with:
          registry: ${'$'}{{ env.REGISTRY }}
          username: ${'$'}{{ github.actor }}
          password: ${'$'}{{ secrets.GITHUB_TOKEN }}
      
      - name: Extract metadata for Docker
        id: meta
        uses: docker/metadata-action@v5
        with:
          images: ${'$'}{{ env.REGISTRY }}/${'$'}{{ env.IMAGE_NAME }}
          tags: |
            type=ref,event=branch
            type=sha,prefix={{branch}}-
            type=raw,value=latest,enable={{is_default_branch}}
      
      - name: Build and push Docker image
        uses: docker/build-push-action@v5
        with:
          context: .
          push: true
          tags: ${'$'}{{ steps.meta.outputs.tags }}
          labels: ${'$'}{{ steps.meta.outputs.labels }}
      
      # Uncomment and configure the deployment target you're using:
      
      # Deploy to Fly.io
      # - name: Deploy to Fly.io
      #   uses: superfly/flyctl-actions/setup-flyctl@master
      # - run: flyctl deploy --remote-only
      #   env:
      #     FLY_API_TOKEN: ${'$'}{{ secrets.FLY_API_TOKEN }}
      
      # Deploy to Render
      # - name: Deploy to Render
      #   run: |
      #     curl -X POST "${'$'}{{ secrets.RENDER_DEPLOY_HOOK_URL }}"
