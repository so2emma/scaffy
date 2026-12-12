package com.example.scaffy.model;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import lombok.AllArgsConstructor;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.ArrayList;
import java.util.List;

/**
 * Reusable entity enum state machine definition compiled to a Spring {@code @Component} bean.
 */
@Data
@NoArgsConstructor
@AllArgsConstructor
@JsonIgnoreProperties(ignoreUnknown = true)
public class StateMachineSpecDto {
    private String id;
    private String name;
    private String entity;
    private String field;
    private String initialState;
    private List<TransitionDto> transitions = new ArrayList<>();

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    @JsonIgnoreProperties(ignoreUnknown = true)
    public static class TransitionDto {
        private String from;
        private String to;
    }
}
