# klient

门面只公开各传输方式都能提供的行为。流上传、空结果和可缺省字段都要经过 wire 往返。

新的全局门面行为写进 [共享一致性套件](test/helpers/conformance.ts)。
