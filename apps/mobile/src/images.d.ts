/** Images bundled with the app. Metro turns each into an asset reference that Image can show. */
declare module '*.png' {
  import type { ImageSourcePropType } from 'react-native';

  const source: ImageSourcePropType;
  export default source;
}
