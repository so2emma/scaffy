package com.example.scaffy.model;

import com.fasterxml.jackson.annotation.JsonProperty;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;

import java.time.OffsetDateTime;
import java.util.UUID;

@Entity
@Table(name = "projects")
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class Project {
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(name = "user_id", nullable = false)
    private UUID userId;

    @Column(nullable = false)
    private String name;

    private String description;

    @Column(name = "diagram_json", columnDefinition = "TEXT", nullable = false)
    private String diagramJson;

    @Column(name = "workflows_json", columnDefinition = "TEXT")
    private String workflowsJson;

    @Column(name = "target_framework")
    private String targetFramework;

    @Column(name = "is_public", nullable = false)
    @Builder.Default
    private Boolean isPublic = false;

    @Column(name = "is_favorited", nullable = false)
    @Builder.Default
    private Boolean isFavorited = false;

    @Column(name = "entity_count", nullable = false)
    @Builder.Default
    private Integer entityCount = 0;

    @Column(name = "design_revision", nullable = false)
    @Builder.Default
    private Long designRevision = 1L;

    @Column(name = "last_accessed_at")
    private OffsetDateTime lastAccessedAt;

    @Column(updatable = false)
    @CreationTimestamp
    private OffsetDateTime createdAt;

    @UpdateTimestamp
    private OffsetDateTime updatedAt;

    @JsonProperty("revision")
    public String getRevision() {
        return "r" + (designRevision != null ? designRevision : 1L);
    }
}
