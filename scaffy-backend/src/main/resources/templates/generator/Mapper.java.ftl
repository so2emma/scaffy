package ${basePackage}.mapper;

import ${basePackage}.entity.${name};
import ${basePackage}.dto.${name}RequestDto;
import ${basePackage}.dto.${name}ResponseDto;
import org.mapstruct.BeanMapping;
import org.mapstruct.Named;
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
    <#if rel.relationType == "ONE_TO_ONE" || rel.relationType == "MANY_TO_ONE">
    @Mapping(target = "${rel.fieldName}", source = "${rel.fieldName}", qualifiedByName = "reference${rel?index}")
    <#else>
    @Mapping(target = "${rel.fieldName}", ignore = true)
    </#if>
    </#list>
    ${name}ResponseDto toDto(${name} entity);

    <#-- Only map scalar fields of related objects. Following their back-references can recurse forever. -->
    <#list relations as rel>
    <#if rel.relationType == "ONE_TO_ONE" || rel.relationType == "MANY_TO_ONE">
    @Named("reference${rel?index}")
    @BeanMapping(ignoreByDefault = true)
    <#list diagramEntities as related>
    <#if related.name == rel.targetType>
    <#list related.attributes as attr>
    @Mapping(target = "${attr.name}", source = "${attr.name}")
    </#list>
    </#if>
    </#list>
    ${basePackage}.dto.${rel.targetType}ResponseDto reference${rel?index}(${basePackage}.entity.${rel.targetType} entity);

    </#if>
    </#list>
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
