package ${basePackage}.mapper;

import ${basePackage}.entity.${name};
import ${basePackage}.dto.${name}RequestDto;
import ${basePackage}.dto.${name}ResponseDto;
import org.mapstruct.Mapper;
import org.mapstruct.Mapping;
import org.mapstruct.MappingTarget;
import java.util.List;

@Mapper(componentModel = "spring")
public interface ${name}Mapper {

    @Mapping(target = "${primaryKeyName}", ignore = true)
    <#if softDelete?? && softDelete>
    @Mapping(target = "deletedAt", ignore = true)
    </#if>
    <#list relations as rel>
    @Mapping(target = "${rel.fieldName}", ignore = true)
    </#list>
    ${name} toEntity(${name}RequestDto dto);

    <#list relations as rel>
    <#if (rel.relationType == "ONE_TO_ONE" || rel.relationType == "MANY_TO_ONE") && rel.otherFieldName?? && rel.otherFieldName != "">
    @Mapping(target = "${rel.fieldName}.${rel.otherFieldName}", ignore = true)
    <#elseif rel.relationType == "ONE_TO_MANY" || rel.relationType == "MANY_TO_MANY">
    @Mapping(target = "${rel.fieldName}", ignore = true)
    </#if>
    </#list>
    ${name}ResponseDto toDto(${name} entity);
    
    List<${name}ResponseDto> toDtoList(List<${name}> entities);

    @Mapping(target = "${primaryKeyName}", ignore = true)
    <#if softDelete?? && softDelete>
    @Mapping(target = "deletedAt", ignore = true)
    </#if>
    <#list relations as rel>
    @Mapping(target = "${rel.fieldName}", ignore = true)
    </#list>
    void updateEntityFromDto(${name}RequestDto dto, @MappingTarget ${name} entity);
}
