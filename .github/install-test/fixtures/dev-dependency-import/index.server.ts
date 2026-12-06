// Install-test fixture: the server entry imports a package that is only a devDependency and that
// Paseo does not provide, so it is missing from a Git install.
import isNumber from "is-number";

export default function contribute() {
  console.log(isNumber(1));
  return () => {};
}
