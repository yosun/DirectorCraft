# AWSCraft classic sprite study

Sixteen transparent PNGs depict AWSCraft resources. The art uses the archived AWS Simple Icons v2.4 deck as a visual reference. This is a local study pack. The project reserves public use of AWS-reference artwork until permission is settled. [Source deck](https://web.archive.org/web/20150810234212/http://media.amazonwebservices.com/architecturecenter/icons/AWS_Simple_Icons_ppt.pptx)

`index.json` records the pixel width and height for each resource ID. Replace the colon in the ID with a hyphen to get the PNG basename. The ground anchor is horizontally centered, two pixels above the bottom edge. A dark or light ground can show through the alpha channel.

The map uses fourteen sprites for resources or group markers. The listener and launch template use their illustrations in the UI and keep readable configuration plates on the map. To see the pack, run `pnpm dev` from the DirectorCraft repository and open `/?domain=aws&awsArt=classic-study` on the local server.
