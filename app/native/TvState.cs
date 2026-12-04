using System;
using System.IO;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Runtime.InteropServices;
class TvState {
 [DllImport("libcapi-media-sound-manager-tv.so.0",EntryPoint="sound_manager_get_master_volume")] static extern int Volume(out int value);
 [DllImport("libcapi-media-sound-manager-tv.so.0",EntryPoint="sound_manager_get_master_mute")] static extern int Mute(out int value);
 [DllImport("libvconf.so.0",EntryPoint="vconf_get_int")] static extern int Source(string key,out int value);
 [DllImport("libcapi-system-info.so.0", EntryPoint = "system_info_get_value_int")]
 static extern int SystemInfoInt(uint key, out int value);

 // Resolve the selector from the installed TV API without loading or running its assembly.
 static uint? OtnKey(string file) {
  try {
   using var stream = File.OpenRead(file);
   using var pe = new PEReader(stream);
   if (!pe.HasMetadata) return null;
   var metadata = pe.GetMetadataReader();
   foreach (var typeHandle in metadata.TypeDefinitions) {
    var type = metadata.GetTypeDefinition(typeHandle);
    if (!metadata.StringComparer.Equals(type.Namespace, "Tizen.TV.System.Config") ||
        !metadata.StringComparer.Equals(type.Name, "SystemInfoKeye")) continue;
    foreach (var fieldHandle in type.GetFields()) {
     var field = metadata.GetFieldDefinition(fieldHandle);
     if (!metadata.StringComparer.Equals(field.Name, "SystemInfoKeyOtnOnoff")) continue;
     var handle = field.GetDefaultValue();
     if (handle.IsNil) return null;
     var constant = metadata.GetConstant(handle);
     return constant.TypeCode == ConstantTypeCode.UInt32 ? metadata.GetBlobReader(constant.Value).ReadUInt32() : (uint?)null;
    }
   }
  } catch (IOException) {} catch (UnauthorizedAccessException) {} catch (BadImageFormatException) {}
  return null;
 }

 static int ReadOtnSupport() {
  uint? key = OtnKey("/usr/share/dotnet.tizen/framework/Tizen.TV.System.dll") ??
              OtnKey("/usr/apps/csapi-tv-tizenfx/shared/lib/Tizen.TV.System.dll");
  if (!key.HasValue) return 0;
  try {
   if (SystemInfoInt(key.Value, out int value) == 0 && (value == 0 || value == 1))
    Console.WriteLine(value == 1 ? "1" : "0");
  } catch (DllNotFoundException) {} catch (EntryPointNotFoundException) {}
  return 0;
 }

 static int Main(string[] args){
  if (args.Length == 1 && args[0] == "--otn-support") return ReadOtnSupport();
  int v=0,m=0,s=0,vr=-1,mr=-1,sr=-1;
  try{vr=Volume(out v);}catch{}
  try{mr=Mute(out m);}catch{}
  try{sr=Source("memory/system/source_type",out s);}catch{}
  Console.WriteLine("{\"volume\":"+(vr==0&&v>=0&&v<=100?v.ToString():"null")+",\"muted\":"+(mr==0&&(m==0||m==1)?(m==1?"true":"false"):"null")+",\"sourceType\":"+(sr==0?s.ToString():"null")+"}");return 0;
 }
}
