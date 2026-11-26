// Match the retained GPU compositor's crop, aspect, alpha and LUT math.
cbuffer Layer : register(b0) {
    float4 position_scale;
    float4 rotation_opacity;
    float4 source_rect;
    float4 mask_rect;
    float4 mask_flags;
    float4 material; // LUT strength, opaque source, reserved, reserved
};
Texture2D<float4> pixels : register(t0);
Texture3D<float4> cube : register(t1);
SamplerState linear_clamp : register(s0);

struct Vertex {
    float4 position : SV_POSITION;
    float2 uv : TEXCOORD0;
    float2 local_uv : TEXCOORD1;
};
Vertex vertex_main(uint index : SV_VertexID) {
    const float2 corners[6] = {
        float2(-1, -1), float2(1, -1), float2(-1, 1),
        float2(-1, 1), float2(1, -1), float2(1, 1)
    };
    float2 corner = corners[index];
    float2 scaled = corner * position_scale.zw;
    float aspect = rotation_opacity.w;
    float c = rotation_opacity.x;
    float s = rotation_opacity.y;
    Vertex result;
    result.position = float4(scaled.x * c - scaled.y * s / aspect + 2 * position_scale.x,
        scaled.x * s * aspect + scaled.y * c - 2 * position_scale.y, 0, 1);
    result.uv = 0.5 + corner * float2(0.5, -0.5);
    result.local_uv = 0.5 + corner * float2(0.5, -0.5) * mask_flags.zw;
    return result;
}

float3 grade(float3 color) {
    float3 coordinates = saturate(color) * 32;
    int3 base = min((int3)floor(coordinates), 31);
    float3 amount = coordinates - base;
    int3 p = base.bgr;
    float3 c00 = lerp(cube.Load(int4(p, 0)).rgb, cube.Load(int4(p + int3(0, 0, 1), 0)).rgb, amount.r);
    float3 c01 = lerp(cube.Load(int4(p + int3(1, 0, 0), 0)).rgb, cube.Load(int4(p + int3(1, 0, 1), 0)).rgb, amount.r);
    float3 c10 = lerp(cube.Load(int4(p + int3(0, 1, 0), 0)).rgb, cube.Load(int4(p + int3(0, 1, 1), 0)).rgb, amount.r);
    float3 c11 = lerp(cube.Load(int4(p + int3(1, 1, 0), 0)).rgb, cube.Load(int4(p + int3(1, 1, 1), 0)).rgb, amount.r);
    return round(saturate(lerp(color, lerp(lerp(c00, c10, amount.g), lerp(c01, c11, amount.g), amount.b), material.x)) * 255) / 255;
}

float4 pixel_main(Vertex vertex) : SV_TARGET {
    float2 uv = source_rect.xy + vertex.uv * source_rect.zw;
    float4 color = pixels.Sample(linear_clamp, uv);
    if (material.y > 0.5) color.a = 1;
    if (material.x > 0 && color.a > 0) color.rgb = grade(color.rgb);
    float2 d = abs(vertex.local_uv - 0.5) - 0.5;
    float distance = length(max(d, 0)) + min(max(d.x, d.y), 0);
    float coverage = saturate(0.5 - distance / max(fwidth(distance), 0.000001));
    float opacity = saturate(color.a * rotation_opacity.z * coverage);
    return float4(color.rgb * opacity, opacity);
}
