package com.example.scaffy.repository;

import com.example.scaffy.model.Project;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface ProjectRepository extends JpaRepository<Project, UUID> {
    List<Project> findByUserIdOrderByUpdatedAtDesc(UUID userId);
    List<Project> findTop5ByUserIdOrderByLastAccessedAtDesc(UUID userId);
    List<Project> findByUserIdAndIsFavoritedTrueOrderByUpdatedAtDesc(UUID userId);
    Optional<Project> findByIdAndUserId(UUID id, UUID userId);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT p FROM Project p WHERE p.id = :id AND p.userId = :userId")
    Optional<Project> findByIdAndUserIdForUpdate(@Param("id") UUID id, @Param("userId") UUID userId);

    @Modifying
    @Query("UPDATE Project p SET p.lastAccessedAt = :ts WHERE p.id = :id AND p.userId = :userId")
    int touchLastAccessedAt(@Param("id") UUID id, @Param("userId") UUID userId, @Param("ts") OffsetDateTime ts);
}
