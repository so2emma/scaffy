package com.example.scaffy;

import com.example.scaffy.mcp.config.McpProperties;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
@EnableConfigurationProperties(McpProperties.class)
public class ScaffyApplication {
    public static void main(String[] args) {
        SpringApplication.run(ScaffyApplication.class, args);
    }
}
