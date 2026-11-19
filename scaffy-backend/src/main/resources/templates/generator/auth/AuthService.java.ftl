package ${basePackage}.auth.service;

import ${basePackage}.auth.dto.AuthResponseDto;
import ${basePackage}.auth.dto.LoginRequestDto;
import ${basePackage}.auth.dto.RegisterRequestDto;

public interface AuthService {
    AuthResponseDto register(RegisterRequestDto registerRequest);
    AuthResponseDto login(LoginRequestDto loginRequest);
}
