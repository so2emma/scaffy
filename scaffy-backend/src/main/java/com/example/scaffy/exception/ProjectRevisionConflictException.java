package com.example.scaffy.exception;

import lombok.Getter;

@Getter
public class ProjectRevisionConflictException extends RuntimeException {
    private final String currentRevision;

    public ProjectRevisionConflictException(String message, String currentRevision) {
        super(message);
        this.currentRevision = currentRevision;
    }
}
