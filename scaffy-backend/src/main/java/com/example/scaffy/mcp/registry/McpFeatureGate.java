package com.example.scaffy.mcp.registry;

import com.example.scaffy.mcp.config.McpProperties;

public enum McpFeatureGate {
    READS,
    GENERATION,
    PROPOSALS,
    WORKFLOWS;

    public boolean isEnabled(McpProperties props) {
        return switch (this) {
            case READS -> props.getFeatures().isReadsEnabled();
            case GENERATION -> props.getFeatures().isGenerationEnabled();
            case PROPOSALS -> props.getFeatures().isProposalsEnabled();
            case WORKFLOWS -> props.getFeatures().isWorkflowsEnabled();
        };
    }
}
